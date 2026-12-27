import { test } from "node:test";
import assert from "node:assert/strict";
import { buildClipFilter, buildClipOrder, compareClips, foldCase, getClipCursor, getSavedGameName, matchesClipFilter, UPLOAD_ID_QUERY } from "../electron/utils/clipFilters.js";

const sqlite = await import("node:sqlite").catch(() => null);

const alex = { id: "alex-id", label: "Alex" };
const clips = [
  { path: "C:\\a", name: "banana.mp4", size: 300, createdAt: 5, gameName: "Rocket League", uploadId: "2" },
  { path: "C:\\b", name: "Apple 100%.mp4", size: 100, createdAt: 4, gameName: "Rocket League 2" },
  { path: "C:\\c", name: "apple_pie.mp4", size: 100, createdAt: 3, gameName: null, savedMetadata: { tags: [alex, "ace"] } },
  { path: "C:\\d", name: "Cherry.mp4", size: 200, createdAt: 3, gameName: "Rocket League", savedMetadata: { tags: ["ace"], originalPath: "C:\\original" }, uploadId: "3" },
  { path: "C:\\e", name: "banana.mp4", size: 100, createdAt: 1, gameName: null, savedMetadata: { tags: [] } },
  { path: "C:\\f", name: "Été 2.mp4", size: 50, createdAt: 0, gameName: null },
  { path: "C:\\g", name: "été 1.mp4", size: 40, createdAt: -1, gameName: null },
];

function createDb() {
  const db = new sqlite.DatabaseSync(":memory:");
  db.function("fold_case", { deterministic: true }, foldCase);
  db.exec("CREATE TABLE clips (path TEXT PRIMARY KEY, name TEXT, size INTEGER, created_at_ms REAL, game_name TEXT, saved_metadata_json TEXT)");
  db.exec("CREATE TABLE clip_uploads (clip_id TEXT PRIMARY KEY, path TEXT NOT NULL)");
  db.exec("INSERT INTO clip_uploads VALUES ('1', 'C:\\a'), ('2', 'C:\\a'), ('3', 'C:\\original')");
  const insert = db.prepare("INSERT INTO clips VALUES (?, ?, ?, ?, ?, ?)");
  for (const clip of clips) {
    insert.run(clip.path, clip.name, clip.size, clip.createdAt, clip.gameName, clip.savedMetadata ? JSON.stringify(clip.savedMetadata) : null);
  }
  return db;
}

function listPaths(db, filters, limit) {
  const paths = [];
  let cursor = null;
  do {
    const filter = buildClipFilter(filters);
    const order = buildClipOrder(filters.sort, cursor);
    const rows = db
      .prepare(`SELECT * FROM clips WHERE 1 ${filter.where} ${order.where} ORDER BY ${order.orderBy} LIMIT ?`)
      .all(...filter.params, ...order.params, limit);
    paths.push(...rows.map((row) => row.path));
    cursor = rows.length === limit ? getClipCursor(filters.sort, rows[rows.length - 1]) : null;
  } while (cursor);
  return paths;
}

test("sorts by date, size and name", () => {
  const order = (sort) => [...clips].sort((a, b) => compareClips(sort, a, b)).map((clip) => clip.path.slice(-1)).join("");
  assert.equal(order("newest"), "abdcefg");
  assert.equal(order("oldest"), "gfecdba");
  assert.equal(order("largest"), "adecbfg");
  assert.equal(order("smallest"), "gfbceda");
  assert.equal(order("nameAsc"), "bcaedgf");
  assert.equal(order("nameDesc"), "fgdeacb");
  assert.equal(order("unknown"), order("newest"));
});

test("filters by name, exact game, uploads and any of the tags", () => {
  const matches = (filters) => clips.filter((clip) => matchesClipFilter(clip, filters)).map((clip) => clip.path.slice(-1)).join("");
  assert.equal(matches({}), "abcdefg");
  assert.equal(matches({ name: "APPLE" }), "bc");
  assert.equal(matches({ name: "100%" }), "b");
  assert.equal(matches({ name: "É" }), "fg");
  assert.equal(matches({ game: "Rocket League" }), "ad");
  assert.equal(matches({ uploaded: true }), "ad");
  assert.equal(matches({ uploaded: false }), "bcefg");
  assert.equal(matches({ uploaded: null }), "abcdefg");
  assert.equal(matches({ tags: [{ id: "alex-id", label: "Alex (renamed)" }] }), "c");
  assert.equal(matches({ tags: [alex, "ace"] }), "cd");
  assert.equal(matches({ name: "cherry", game: "Rocket League", tags: ["ace"] }), "d");
});

test("finds a clip's newest upload, counting uploads of its original", { skip: !sqlite }, () => {
  const db = createDb();
  const getUploadId = (clip) => db.prepare(UPLOAD_ID_QUERY).get(clip.path, clip.savedMetadata?.originalPath || null)?.clip_id;
  for (const clip of clips) {
    assert.equal(getUploadId(clip), clip.uploadId);
  }

  const [uploadedTwice, , , savedCopy] = clips;
  db.exec("INSERT INTO clip_uploads VALUES ('0', 'C:\\a'), ('00', 'C:\\d')");
  assert.equal(getUploadId(uploadedTwice), "0");
  assert.equal(getUploadId(savedCopy), "00");

  db.exec("DELETE FROM clip_uploads WHERE clip_id IN ('0', '00')");
  assert.equal(getUploadId(uploadedTwice), "2");
  assert.equal(getUploadId(savedCopy), "3");
});

test("the index query pages through the same clips in the same order", { skip: !sqlite }, () => {
  const db = createDb();
  const filterSets = [{}, { name: "APPLE" }, { name: "100%" }, { name: "_" }, { name: "É" }, { game: "Rocket League" }, { tags: [alex] }, { tags: [alex, "ace"] }, { uploaded: true }, { uploaded: false }, { uploaded: null }, { name: "nothing" }];
  for (const sort of ["newest", "oldest", "largest", "smallest", "nameAsc", "nameDesc", "unknown"]) {
    for (const filterSet of filterSets) {
      const filters = { ...filterSet, sort };
      const expected = clips
        .filter((clip) => matchesClipFilter(clip, filters))
        .sort((a, b) => compareClips(sort, a, b))
        .map((clip) => clip.path);
      for (const limit of [1, 2, 10]) {
        assert.deepEqual(listPaths(db, filters, limit), expected, JSON.stringify({ filters, limit }));
      }
    }
  }
  db.close();
});

test("names a saved clip's game without the release year", () => {
  assert.equal(getSavedGameName({ game: { id: 1, label: "Rocket League (2015)" } }), "Rocket League");
  assert.equal(getSavedGameName({ game: { id: 1, name: "Minecraft" } }), "Minecraft");
  assert.equal(getSavedGameName({ game: null }), null);
  assert.equal(getSavedGameName(null), null);
});

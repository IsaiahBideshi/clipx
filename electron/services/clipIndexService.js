import { app } from "electron";
import { EventEmitter } from "events";
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import chokidar from "chokidar";

import { getFastFileId, isSameFileContent } from "../utils/hashing.js";
import { isSkippableMediaDirectory, isSupportedVideoFile } from "../utils/videoFiles.js";
import { LEVEL_SEPARATOR } from "../utils/audioMix.js";
import { CLIP_MANIFEST_NAME, getManifestFile } from "../utils/clipManifest.js";
import { buildClipFilter, buildClipOrder, foldCase, getClipCursor, getSavedGameName, getTagKey, UPLOAD_ID_QUERY } from "../utils/clipFilters.js";

const DB_FILE_NAME = "clip-index.sqlite";
const LEGACY_CLIPS_DATA_FILE = "clipsData.json";
const SAVED_CLIPS_DIR_NAME = "ClipX Videos";
const DEFAULT_PAGE_SIZE = 60;
const MAX_PAGE_SIZE = 200;
const LIVE_EVENT_DEBOUNCE_MS = 450;

let db = null;
const watcherByRootPath = new Map();
const reconcileByRootPath = new Map();
const liveEventTimers = new Map();
const rewritingPaths = new Set();
let legacyClipDataCache = null;
let legacyClipDataCacheMs = 0;

export const clipIndexEvents = new EventEmitter();

function normalizeStoredPath(input) {
  return path.normalize(String(input || ""));
}

export function getLegacyClipDataPath() {
  return path.join(app.getPath(app.isPackaged ? "appData" : "userData"), LEGACY_CLIPS_DATA_FILE);
}

function getClipxDataDir() {
  const clipxDir = app.getPath("userData");
  fs.mkdirSync(clipxDir, { recursive: true });
  return clipxDir;
}

export function getWatchedRootForPath(filePath) {
  const normalizedFilePath = normalizeStoredPath(filePath);
  let matchedRoot = null;
  for (const rootPath of watcherByRootPath.keys()) {
    if (isInsideRoot(rootPath, normalizedFilePath) && (!matchedRoot || rootPath.length > matchedRoot.length)) {
      matchedRoot = rootPath;
    }
  }
  return matchedRoot;
}

function getDb() {
  if (db) {
    return db;
  }

  try {
    db = new Database(path.join(getClipxDataDir(), DB_FILE_NAME));
  } catch (error) {
    if (error?.code === "ERR_DLOPEN_FAILED" || /NODE_MODULE_VERSION/.test(String(error?.message || ""))) {
      error.message = `${error.message}\n\nClipX uses Electron, so native modules must be rebuilt for Electron's Node ABI. Run: npm.cmd run rebuild:electron`;
    }
    throw error;
  }
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.function("fold_case", { deterministic: true }, foldCase);
  db.exec(`
    CREATE TABLE IF NOT EXISTS clips (
      path TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      root_path TEXT NOT NULL,
      collection TEXT NOT NULL CHECK (collection IN ('source', 'saved')),
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      created_at_ms REAL NOT NULL,
      modified_at_ms REAL NOT NULL,
      indexed_at_ms REAL NOT NULL,
      missing INTEGER NOT NULL DEFAULT 0,
      thumbnail_path TEXT,
      saved_metadata_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_clips_page
      ON clips(root_path, collection, missing, created_at_ms DESC, id DESC);

    CREATE INDEX IF NOT EXISTS idx_clips_id
      ON clips(id);

    CREATE TABLE IF NOT EXISTS clip_uploads (
      clip_id TEXT PRIMARY KEY,
      path TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_clip_uploads_path
      ON clip_uploads(path);

    CREATE TABLE IF NOT EXISTS clip_drafts (
      path TEXT PRIMARY KEY,
      draft_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sounds (
      file TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      duration REAL NOT NULL,
      added_at_ms REAL NOT NULL
    );
  `);

  const columns = new Set(db.prepare("PRAGMA table_info(clips)").all().map((column) => column.name));
  if (!columns.has("group_path")) {
    db.exec("ALTER TABLE clips ADD COLUMN group_path TEXT");
  }
  if (!columns.has("group_role")) {
    db.exec("ALTER TABLE clips ADD COLUMN group_role TEXT");
  }
  if (!columns.has("session_id")) {
    db.exec("ALTER TABLE clips ADD COLUMN session_id TEXT");
  }
  if (!columns.has("game_name")) {
    db.exec("ALTER TABLE clips ADD COLUMN game_name TEXT");
  }
  if (!columns.has("is_new")) {
    db.exec("ALTER TABLE clips ADD COLUMN is_new INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_clips_original
      ON clips(json_extract(saved_metadata_json, '$.originalPath'))
  `);

  return db;
}

function parseJson(value) {
  if (!value) {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch (_error) {
    return null;
  }
}

function rowToClip(row) {
  if (!row) {
    return null;
  }

  let thumbnailPath = row.thumbnail_path || null;
  if (thumbnailPath && !fs.existsSync(thumbnailPath)) {
    getDb()
      .prepare("UPDATE clips SET thumbnail_path = NULL WHERE path = ?")
      .run(normalizeStoredPath(row.path));
    thumbnailPath = null;
  }

  const savedMetadata = parseJson(row.saved_metadata_json);

  return {
    id: row.id,
    name: row.name,
    path: row.path,
    size: row.size,
    createdAt: row.created_at_ms,
    modifiedAt: row.modified_at_ms,
    createdAtMs: row.created_at_ms,
    modifiedAtMs: row.modified_at_ms,
    collection: row.collection,
    thumbnailPath,
    savedMetadata,
    groupPath: row.group_path || null,
    groupRole: row.group_role || null,
    sessionId: row.session_id || null,
    gameName: row.game_name || null,
    isNew: Boolean(row.is_new),
    uploadId: getDb()
      .prepare(UPLOAD_ID_QUERY)
      .pluck()
      .get(row.path, savedMetadata?.originalPath || null) || null,
  };
}

function readClipManifest(dirPath) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dirPath, CLIP_MANIFEST_NAME), "utf-8"));
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.error("ClipX: Failed to read clip manifest:", error);
    }
    return null;
  }
}

function getClipGroupInfo(filePath) {
  const dirPath = path.dirname(filePath);
  const manifest = readClipManifest(dirPath);
  const entry = getManifestFile(manifest, path.basename(filePath));
  return entry
    ? {
        groupPath: dirPath,
        groupRole: entry.role,
        createdAtMs: Date.parse(manifest.createdAt),
        sessionId: manifest.sessionId || null,
        gameName: manifest.game?.name || null,
      }
    : { groupPath: null, groupRole: null, createdAtMs: NaN, sessionId: null, gameName: null };
}

function emitIndexEvent(event) {
  clipIndexEvents.emit("change", {
    ...event,
    emittedAt: Date.now(),
  });
}

function emitIndexingStatus(rootPath, indexing, extra = {}) {
  emitIndexEvent({
    type: "indexing-status",
    rootPath,
    indexing,
    ...extra,
  });
}

function isInsideRoot(rootPath, filePath) {
  const relativePath = path.relative(rootPath, filePath);
  return relativePath && !relativePath.startsWith("..") && !path.isAbsolute(relativePath);
}

function pathSegments(filePath) {
  return normalizeStoredPath(filePath).split(/[\\/]+/).filter(Boolean);
}

function isIgnoredPath(filePath) {
  return pathSegments(filePath).some((segment) => {
    const normalized = segment.toLowerCase();
    return normalized === "thumbs" || normalized === "saved clips thumbs" || normalized === ".recording";
  });
}

function getCollectionForPath(rootPath, filePath) {
  const relativePath = path.relative(rootPath, filePath);
  const segments = relativePath.split(/[\\/]+/).filter(Boolean);
  const hasSavedSegment = segments.some(
    (segment) => segment.toLowerCase() === SAVED_CLIPS_DIR_NAME.toLowerCase()
  );
  return hasSavedSegment ? "saved" : "source";
}

function shouldIndexFile(rootPath, filePath) {
  return (
    isInsideRoot(rootPath, filePath) &&
    !isIgnoredPath(filePath) &&
    isSupportedVideoFile(filePath)
  );
}

function readLegacyClipData() {
  const now = Date.now();
  if (legacyClipDataCache && now - legacyClipDataCacheMs < 2000) {
    return legacyClipDataCache;
  }

  const legacyPath = getLegacyClipDataPath();
  try {
    const raw = fs.readFileSync(legacyPath, "utf-8");
    const parsed = raw.trim() ? JSON.parse(raw) : { clips: [] };
    const clips = Array.isArray(parsed?.clips) ? parsed.clips : Array.isArray(parsed) ? parsed : [];
    legacyClipDataCache = clips;
    legacyClipDataCacheMs = now;
    return clips;
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.error("ClipX: Failed to read legacy clipsData.json:", error);
    }
    legacyClipDataCache = [];
    legacyClipDataCacheMs = now;
    return [];
  }
}

function findLegacyClipMetadata(filePath) {
  const normalizedPath = normalizeStoredPath(filePath);
  return readLegacyClipData().find((item) => normalizeStoredPath(item?.path) === normalizedPath) || null;
}

function getRowByPath(filePath) {
  return getDb()
    .prepare("SELECT * FROM clips WHERE path = ?")
    .get(normalizeStoredPath(filePath));
}

function hidesOriginal(table) {
  return `COALESCE(json_extract(${table}.saved_metadata_json, '$.merged'), 0) = 0`;
}

function isHiddenOriginal(filePath) {
  return Boolean(
    getDb()
      .prepare(`SELECT 1 FROM clips WHERE missing = 0 AND json_extract(saved_metadata_json, '$.originalPath') = ? AND ${hidesOriginal("clips")}`)
      .get(normalizeStoredPath(filePath))
  );
}

function emitOriginalVisibility(savedRow) {
  const originalPath = parseJson(savedRow?.saved_metadata_json)?.originalPath;
  const original = originalPath ? getRowByPath(originalPath) : null;
  if (!original || original.missing || original.group_role === "secondary") {
    return;
  }

  emitIndexEvent({
    type: isHiddenOriginal(original.path) ? "removed" : "updated",
    rootPath: original.root_path,
    collection: original.collection,
    clip: rowToClip(original),
  });
}

export function getLocalClip(clipPath) {
  const row = getRowByPath(clipPath);
  return row && !row.missing ? rowToClip(row) : null;
}

export function getOriginalClip(clipPath) {
  const originalPath = getIndexedClipData(clipPath)?.originalPath;
  return originalPath ? getLocalClip(originalPath) : null;
}

export function getSavedClip(originalPath) {
  const row = getDb()
    .prepare(`
      SELECT * FROM clips
      WHERE missing = 0 AND json_extract(saved_metadata_json, '$.originalPath') = ?
      ORDER BY created_at_ms DESC, id DESC
      LIMIT 1
    `)
    .get(normalizeStoredPath(originalPath));
  return rowToClip(row);
}

function moveDraftSources(oldPath, newPath) {
  const update = getDb().prepare("UPDATE clip_drafts SET draft_json = replace(draft_json, ?, ?) WHERE instr(draft_json, ?) > 0");
  for (const end of ['"', LEVEL_SEPARATOR]) {
    const write = (clipPath) => `${JSON.stringify(clipPath).slice(0, -1)}${end}`;
    update.run(write(oldPath), write(newPath), write(oldPath));
  }
}

export function moveClipReferences(oldPath, newPath) {
  if (oldPath === newPath) {
    return;
  }

  getDb().prepare("DELETE FROM clips WHERE path = ?").run(normalizeStoredPath(newPath));
  getDb().prepare("DELETE FROM clip_uploads WHERE path = ?").run(normalizeStoredPath(newPath));
  saveClipDraft(newPath, getClipDraft(oldPath));
  saveClipDraft(oldPath, null);
  moveDraftSources(normalizeStoredPath(oldPath), normalizeStoredPath(newPath));
  getDb()
    .prepare(`
      UPDATE clips
      SET saved_metadata_json = json_set(saved_metadata_json, '$.originalPath', ?)
      WHERE json_extract(saved_metadata_json, '$.originalPath') = ?
    `)
    .run(normalizeStoredPath(newPath), normalizeStoredPath(oldPath));
  getDb()
    .prepare("UPDATE clip_uploads SET path = ? WHERE path = ?")
    .run(normalizeStoredPath(newPath), normalizeStoredPath(oldPath));
}

function emitUploadChange(clipPath) {
  const rows = getDb()
    .prepare(`
      SELECT * FROM clips
      WHERE missing = 0
        AND (group_role IS NULL OR group_role != 'secondary')
        AND (path = ? OR json_extract(saved_metadata_json, '$.originalPath') = ?)
    `)
    .all(clipPath, clipPath);
  for (const row of rows) {
    if (!isHiddenOriginal(row.path)) {
      emitIndexEvent({ type: "updated", rootPath: row.root_path, collection: row.collection, clip: rowToClip(row) });
    }
  }
}

export function addClipUpload(clipPath, clipId) {
  const normalizedPath = normalizeStoredPath(clipPath);
  getDb().prepare("INSERT OR REPLACE INTO clip_uploads (clip_id, path) VALUES (?, ?)").run(clipId, normalizedPath);
  emitUploadChange(normalizedPath);
}

export function getClipUploadIds() {
  return getDb().prepare("SELECT clip_id FROM clip_uploads").pluck().all();
}

export function removeClipUpload(clipId) {
  const row = getDb().prepare("DELETE FROM clip_uploads WHERE clip_id = ? RETURNING path").get(clipId);
  if (row) {
    emitUploadChange(row.path);
  }
}

export function getClipDraft(clipPath) {
  return parseJson(getDb().prepare("SELECT draft_json FROM clip_drafts WHERE path = ?").pluck().get(normalizeStoredPath(clipPath)));
}

export function listClipDrafts() {
  return getDb().prepare("SELECT draft_json FROM clip_drafts").pluck().all();
}

export function saveClipDraft(clipPath, draft) {
  const normalizedPath = normalizeStoredPath(clipPath);
  if (draft) {
    getDb().prepare("INSERT OR REPLACE INTO clip_drafts (path, draft_json) VALUES (?, ?)").run(normalizedPath, JSON.stringify(draft));
  } else {
    getDb().prepare("DELETE FROM clip_drafts WHERE path = ?").run(normalizedPath);
  }
}

export function listSounds() {
  return getDb().prepare("SELECT file, name, duration FROM sounds ORDER BY added_at_ms DESC").all();
}

export function addSound({ file, name, duration }) {
  getDb().prepare("INSERT OR REPLACE INTO sounds (file, name, duration, added_at_ms) VALUES (?, ?, ?, ?)").run(file, name, duration, Date.now());
}

export function removeSound(file) {
  getDb().prepare("DELETE FROM sounds WHERE file = ?").run(file);
}

export function forgetClip(clipPath) {
  saveClipDraft(clipPath, null);
  if (!isHiddenOriginal(clipPath)) {
    getDb().prepare("DELETE FROM clip_uploads WHERE path = ?").run(normalizeStoredPath(clipPath));
  }
}

function getListedClipsQuery(rootPath, collection, filters) {
  const filter = buildClipFilter(filters);
  return {
    from: `
      FROM clips
      WHERE clips.root_path = ?
        AND clips.collection IN (?, ?)
        AND clips.missing = 0
        AND (clips.group_role IS NULL OR clips.group_role != 'secondary')
        AND NOT EXISTS (
          SELECT 1
          FROM clips saved
          WHERE saved.missing = 0
            AND json_extract(saved.saved_metadata_json, '$.originalPath') = +clips.path
            AND ${hidesOriginal("saved")}
        )
        ${filter.where}
    `,
    params: [rootPath, "saved", collection === "saved" ? "saved" : "source", ...filter.params],
  };
}

export function listLocalClips(options = {}) {
  const rootPath = normalizeStoredPath(options.rootPath);
  const sort = options.filters?.sort;
  const limit = Math.min(
    Math.max(Number(options.limit) || DEFAULT_PAGE_SIZE, 1),
    MAX_PAGE_SIZE
  );

  if (!rootPath) {
    return { clips: [], nextCursor: null, hasMore: false };
  }

  const { from, params } = getListedClipsQuery(rootPath, options.collection, options.filters);
  const order = buildClipOrder(sort, options.cursor);
  const rows = getDb()
    .prepare(`SELECT clips.* ${from} ${order.where} ORDER BY ${order.orderBy} LIMIT ?`)
    .all(...params, ...order.params, limit + 1);

  const pageRows = rows.slice(0, limit);

  return {
    clips: pageRows.map(rowToClip),
    hasMore: rows.length > limit,
    nextCursor: getClipCursor(sort, pageRows[pageRows.length - 1]),
  };
}

export function getLocalClipSummary(options = {}) {
  const rootPath = normalizeStoredPath(options.rootPath);
  const filtered = getListedClipsQuery(rootPath, options.collection, options.filters);
  const all = getListedClipsQuery(rootPath, options.collection);
  const tags = getDb()
    .prepare(`SELECT clips.saved_metadata_json ${all.from} AND clips.saved_metadata_json IS NOT NULL`)
    .all(...all.params)
    .flatMap((row) => parseJson(row.saved_metadata_json)?.tags || []);

  return {
    count: getDb().prepare(`SELECT COUNT(*) AS count ${filtered.from}`).get(...filtered.params).count,
    games: getDb()
      .prepare(`SELECT DISTINCT clips.game_name ${all.from} AND clips.game_name IS NOT NULL ORDER BY clips.game_name COLLATE NOCASE`)
      .all(...all.params)
      .map((row) => row.game_name),
    tags: Array.from(new Map(tags.map((tag) => [getTagKey(tag), tag])).values()),
  };
}

export function getCachedThumbnailPath(videoPath) {
  const row = getDb()
    .prepare("SELECT thumbnail_path FROM clips WHERE path = ? AND missing = 0")
    .get(normalizeStoredPath(videoPath));

  if (!row?.thumbnail_path) {
    return null;
  }

  if (!fs.existsSync(row.thumbnail_path)) {
    getDb()
      .prepare("UPDATE clips SET thumbnail_path = NULL WHERE path = ?")
      .run(normalizeStoredPath(videoPath));
    return null;
  }

  return row.thumbnail_path;
}

export function setCachedThumbnailPath(videoPath, thumbnailPath) {
  getDb()
    .prepare("UPDATE clips SET thumbnail_path = ?, indexed_at_ms = ? WHERE path = ?")
    .run(normalizeStoredPath(thumbnailPath), Date.now(), normalizeStoredPath(videoPath));
}

export function getIndexedClipData(clipPath) {
  const row = getDb()
    .prepare("SELECT saved_metadata_json FROM clips WHERE path = ?")
    .get(normalizeStoredPath(clipPath));

  return parseJson(row?.saved_metadata_json);
}

export function isIndexedClipNew(clipPath) {
  return Boolean(getRowByPath(clipPath)?.is_new);
}

export function markIndexedClipSeen(clipPath) {
  const normalizedPath = normalizeStoredPath(clipPath);
  const { changes } = getDb()
    .prepare("UPDATE clips SET is_new = 0 WHERE path = ? AND is_new = 1")
    .run(normalizedPath);
  if (!changes) {
    return;
  }

  const row = getRowByPath(normalizedPath);
  emitIndexEvent({ type: "updated", rootPath: row.root_path, collection: row.collection, clip: rowToClip(row) });
}

export function setIndexedClipMetadata(clipPath, metadata) {
  if (!metadata || typeof metadata !== "object") {
    return;
  }

  legacyClipDataCache = null;
  getDb()
    .prepare("UPDATE clips SET saved_metadata_json = ?, indexed_at_ms = ? WHERE path = ?")
    .run(JSON.stringify(metadata), Date.now(), normalizeStoredPath(clipPath));
}

export async function keepUploadsDuring(filePath, rewrite) {
  const normalizedFilePath = normalizeStoredPath(filePath);
  rewritingPaths.add(normalizedFilePath);
  try {
    return await rewrite();
  } finally {
    rewritingPaths.delete(normalizedFilePath);
  }
}

export async function upsertIndexedClip(rootPath, filePath, options = {}) {
  const normalizedRootPath = normalizeStoredPath(rootPath);
  const normalizedFilePath = normalizeStoredPath(filePath);

  if (!shouldIndexFile(normalizedRootPath, normalizedFilePath)) {
    return null;
  }

  const rewriting = rewritingPaths.has(normalizedFilePath);
  let stats;
  try {
    stats = await fs.promises.stat(normalizedFilePath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      markIndexedClipMissing(normalizedFilePath, options);
      return null;
    }
    throw error;
  }

  if (!stats.isFile()) {
    return null;
  }

  const id = await getFastFileId(normalizedFilePath, stats);
  const collection = getCollectionForPath(normalizedRootPath, normalizedFilePath);
  const existingRow = getRowByPath(normalizedFilePath);
  const savedMetadata =
    options.savedMetadata ||
    (collection === "saved" && !existingRow?.saved_metadata_json ? findLegacyClipMetadata(normalizedFilePath) : null);
  const { groupPath, groupRole, createdAtMs, sessionId, gameName } = getClipGroupInfo(normalizedFilePath);
  const savedGameName = getSavedGameName(savedMetadata || parseJson(existingRow?.saved_metadata_json));
  if (existingRow && !rewriting && !rewritingPaths.has(normalizedFilePath) && !isSameFileContent(existingRow.id, id)) {
    forgetClip(normalizedFilePath);
  }

  getDb()
    .prepare(`
      INSERT INTO clips (
        path,
        id,
        root_path,
        collection,
        name,
        size,
        created_at_ms,
        modified_at_ms,
        indexed_at_ms,
        missing,
        saved_metadata_json,
        group_path,
        group_role,
        session_id,
        game_name,
        is_new
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        is_new = COALESCE(?, clips.is_new),
        group_path = excluded.group_path,
        group_role = excluded.group_role,
        session_id = excluded.session_id,
        game_name = excluded.game_name,
        id = excluded.id,
        root_path = excluded.root_path,
        collection = excluded.collection,
        name = excluded.name,
        size = excluded.size,
        created_at_ms = excluded.created_at_ms,
        modified_at_ms = excluded.modified_at_ms,
        indexed_at_ms = excluded.indexed_at_ms,
        missing = 0,
        saved_metadata_json = COALESCE(excluded.saved_metadata_json, clips.saved_metadata_json)
    `)
    .run(
      normalizedFilePath,
      id,
      normalizedRootPath,
      collection,
      path.basename(normalizedFilePath),
      stats.size,
      Number.isFinite(createdAtMs) ? createdAtMs : stats.birthtimeMs,
      stats.mtimeMs,
      Date.now(),
      savedMetadata ? JSON.stringify(savedMetadata) : null,
      groupPath,
      groupRole,
      sessionId,
      gameName || savedGameName,
      options.isNew ? 1 : 0,
      options.isNew == null ? null : Number(options.isNew)
    );

  const row = getRowByPath(normalizedFilePath);
  const clip = rowToClip(row);
  if (options.emitChange && groupRole !== "secondary" && !isHiddenOriginal(normalizedFilePath)) {
    emitIndexEvent({
      type: existingRow ? "updated" : "added",
      rootPath: normalizedRootPath,
      collection,
      clip,
    });
  } else if (options.emitChange && existingRow && existingRow.group_role !== "secondary") {
    emitIndexEvent({ type: "removed", rootPath: normalizedRootPath, collection, clip });
  }
  if (options.emitChange) {
    emitOriginalVisibility(row);
  }

  return clip;
}

export function getClipGroup(clipPath) {
  const dirPath = path.dirname(normalizeStoredPath(clipPath));
  const manifest = readClipManifest(dirPath);
  if (!getManifestFile(manifest, path.basename(clipPath))) {
    return null;
  }

  return {
    path: dirPath,
    manifest,
    files: manifest.files
      .map((entry) => ({ ...entry, path: path.join(dirPath, entry.file) }))
      .filter((entry) => path.dirname(entry.path) === dirPath && fs.existsSync(entry.path)),
  };
}

export function markIndexedClipMissing(filePath, options = {}) {
  const normalizedFilePath = normalizeStoredPath(filePath);
  const existingRow = getRowByPath(normalizedFilePath);

  if (!existingRow) {
    return null;
  }

  getDb()
    .prepare("UPDATE clips SET missing = 1, indexed_at_ms = ? WHERE path = ?")
    .run(Date.now(), normalizedFilePath);

  const clip = rowToClip({ ...existingRow, missing: 1 });
  if (options.emitChange) {
    emitIndexEvent({
      type: "removed",
      rootPath: existingRow.root_path,
      collection: existingRow.collection,
      clip,
    });
    emitOriginalVisibility(existingRow);
  }

  return clip;
}

function queueLiveUpsert(rootPath, filePath) {
  const normalizedRootPath = normalizeStoredPath(rootPath);
  const normalizedFilePath = normalizeStoredPath(filePath);

  if (!shouldIndexFile(normalizedRootPath, normalizedFilePath)) {
    return;
  }

  if (liveEventTimers.has(normalizedFilePath)) {
    clearTimeout(liveEventTimers.get(normalizedFilePath));
  }

  liveEventTimers.set(
    normalizedFilePath,
    setTimeout(async () => {
      liveEventTimers.delete(normalizedFilePath);
      try {
        await upsertIndexedClip(normalizedRootPath, normalizedFilePath, { emitChange: true });
      } catch (error) {
        console.error("ClipX: Failed to index changed clip:", normalizedFilePath, error);
      }
    }, LIVE_EVENT_DEBOUNCE_MS)
  );
}

function ensureWatcher(rootPath) {
  const normalizedRootPath = normalizeStoredPath(rootPath);
  if (!normalizedRootPath || watcherByRootPath.has(normalizedRootPath)) {
    return;
  }

  const watcher = chokidar.watch(normalizedRootPath, {
    ignoreInitial: true,
    awaitWriteFinish: {
      stabilityThreshold: 1200,
      pollInterval: 150,
    },
    ignored: (candidatePath) => isIgnoredPath(candidatePath),
  });

  watcher
    .on("add", (filePath) => queueLiveUpsert(normalizedRootPath, filePath))
    .on("change", (filePath) => queueLiveUpsert(normalizedRootPath, filePath))
    .on("unlink", (filePath) => markIndexedClipMissing(filePath, { emitChange: true }))
    .on("error", (error) => {
      console.error("ClipX: Clip index watcher failed:", error);
      emitIndexingStatus(normalizedRootPath, false, { error: String(error?.message || error) });
    });

  watcherByRootPath.set(normalizedRootPath, watcher);
}

async function reconcileRoot(rootPath) {
  const normalizedRootPath = normalizeStoredPath(rootPath);
  const seenPaths = new Set();
  emitIndexingStatus(normalizedRootPath, true);

  try {
    if (!fs.existsSync(normalizedRootPath)) {
      emitIndexingStatus(normalizedRootPath, false, {
        indexedCount: 0,
        error: "Root folder does not exist",
      });
      return;
    }

    const pendingDirs = [normalizedRootPath];
    while (pendingDirs.length > 0) {
      const currentDir = pendingDirs.pop();
      let entries = [];

      try {
        entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
      } catch (error) {
        console.error("ClipX: Failed to read directory while indexing:", currentDir, error);
        continue;
      }

      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);

        if (entry.isDirectory()) {
          if (!isSkippableMediaDirectory(fullPath)) {
            pendingDirs.push(fullPath);
          }
          continue;
        }

        if (!entry.isFile() || !shouldIndexFile(normalizedRootPath, fullPath)) {
          continue;
        }

        const normalizedFilePath = normalizeStoredPath(fullPath);
        seenPaths.add(normalizedFilePath);

        try {
          await upsertIndexedClip(normalizedRootPath, normalizedFilePath);
        } catch (error) {
          console.error("ClipX: Failed to index clip:", normalizedFilePath, error);
        }
      }
    }

    const rows = getDb()
      .prepare("SELECT path FROM clips WHERE root_path = ? AND missing = 0")
      .all(normalizedRootPath);

    const markMissing = getDb().prepare("UPDATE clips SET missing = 1, indexed_at_ms = ? WHERE path = ?");
    const markMissingTransaction = getDb().transaction((staleRows) => {
      const now = Date.now();
      for (const row of staleRows) {
        markMissing.run(now, row.path);
      }
    });

    markMissingTransaction(rows.filter((row) => !seenPaths.has(row.path)));
    emitIndexingStatus(normalizedRootPath, false, { indexedCount: seenPaths.size });
  } catch (error) {
    console.error("ClipX: Clip index reconciliation failed:", error);
    emitIndexingStatus(normalizedRootPath, false, { error: String(error?.message || error) });
  }
}

export async function refreshLocalClipIndex(options = {}) {
  const rootPath = normalizeStoredPath(options.rootPath);
  if (!rootPath) {
    throw new TypeError("refresh-local-clip-index: rootPath must be a non-empty string");
  }

  ensureWatcher(rootPath);

  if (!reconcileByRootPath.has(rootPath)) {
    const reconcilePromise = reconcileRoot(rootPath).finally(() => {
      reconcileByRootPath.delete(rootPath);
    });
    reconcileByRootPath.set(rootPath, reconcilePromise);
  }

  return { indexing: true };
}

export async function closeClipIndexService() {
  const watchers = Array.from(watcherByRootPath.values());
  watcherByRootPath.clear();
  liveEventTimers.forEach((timer) => clearTimeout(timer));
  liveEventTimers.clear();
  await Promise.allSettled(watchers.map((watcher) => watcher.close()));

  if (db) {
    db.close();
    db = null;
  }
}

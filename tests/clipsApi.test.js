import { test } from "node:test";
import assert from "node:assert/strict";
import { findDeletedClipIds, getClipTagsError } from "../src/lib/clipsApi.js";

function fakeClient(existing, error = null) {
  const requests = [];
  return {
    requests,
    from: () => ({
      select: () => ({
        in: (_column, ids) => ({
          setHeader: (name, value) => {
            requests.push({ ids, [name]: value });
            return Promise.resolve(error ? { data: null, error } : { data: ids.filter((id) => existing.has(id)).map((id) => ({ id })), error: null });
          },
        }),
      }),
    }),
  };
}

test("finds uploaded clips that were deleted, 100 ids per request", async () => {
  const ids = Array.from({ length: 250 }, (_, i) => String(i));
  const client = fakeClient(new Set(ids.filter((id) => id !== "5" && id !== "220")));
  assert.deepEqual(await findDeletedClipIds(client, { access_token: "token" }, ids), ["5", "220"]);
  assert.deepEqual(client.requests.map((request) => request.ids.length), [100, 100, 50]);
  assert.equal(client.requests[0].Authorization, "Bearer token");
});

test("deletes nothing when a request fails", async () => {
  await assert.rejects(findDeletedClipIds(fakeClient(new Set(), new Error("JWT expired")), { access_token: "old" }, ["1"]), /JWT expired/);
});

test("allows up to 20 tags", () => {
  assert.equal(getClipTagsError(Array(20).fill("tag")), null);
  assert.equal(getClipTagsError(Array(21).fill("tag")), "A clip can have at most 20 tags");
});

test("allows tags up to 50 characters after trimming", () => {
  assert.equal(getClipTagsError(["a".repeat(50)]), null);
  assert.equal(getClipTagsError([`  ${"a".repeat(50)}  `]), null);
  assert.equal(getClipTagsError(["a".repeat(51)]), "Tags must be 50 characters or fewer");
});

test("counts emoji as one character", () => {
  assert.equal(getClipTagsError(["😀".repeat(50)]), null);
});

test("ignores tags that are not strings", () => {
  assert.equal(getClipTagsError([null, 42]), null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getFolderSize } from "../electron/utils/folderSize.js";

test("adds up every file in a folder and its subfolders", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "clipx-size-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.equal(await getFolderSize(root), 0);

  fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
  fs.writeFileSync(path.join(root, "one.mp4"), Buffer.alloc(100));
  fs.writeFileSync(path.join(root, "a", "clip.json"), Buffer.alloc(20));
  fs.writeFileSync(path.join(root, "a", "b", "two.mp4"), Buffer.alloc(3));
  assert.equal(await getFolderSize(root), 123);
});

test("fails when the folder itself can't be read", async () => {
  await assert.rejects(getFolderSize(path.join(os.tmpdir(), "clipx-missing-folder")), { code: "ENOENT" });
});

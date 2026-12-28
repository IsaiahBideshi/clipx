import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { app } from "electron";

import { getImageExtension } from "../utils/mime.js";
import { listClipDrafts } from "./clipIndexService.js";

const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

function getImagesDir() {
  return path.join(app.getPath("userData"), "clip-images");
}

export async function saveByHash(dir, bytes, extension) {
  const filePath = path.join(dir, `${crypto.createHash("sha256").update(bytes).digest("hex")}${extension}`);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(filePath, bytes);
  return filePath;
}

export async function deleteUnusedFiles(dir, kept = []) {
  const names = (await fs.promises.readdir(dir).catch(() => [])).filter((name) => !kept.includes(name));
  if (!names.length) {
    return;
  }

  const drafts = listClipDrafts();
  const unused = names.filter((name) => !drafts.some((draft) => draft.includes(name)));
  await Promise.all(unused.map((name) => fs.promises.rm(path.join(dir, name), { force: true })));
}

export async function saveClipImage(bytes) {
  const extension = bytes instanceof Uint8Array && bytes.length <= MAX_IMAGE_BYTES ? getImageExtension(bytes) : null;
  return extension ? await saveByHash(getImagesDir(), bytes, extension) : null;
}

export async function deleteUnusedClipImages() {
  await deleteUnusedFiles(getImagesDir());
}

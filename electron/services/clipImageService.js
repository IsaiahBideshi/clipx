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

export async function saveClipImage(bytes) {
  const extension = bytes instanceof Uint8Array && bytes.length <= MAX_IMAGE_BYTES ? getImageExtension(bytes) : null;
  if (!extension) {
    return null;
  }

  const imagePath = path.join(getImagesDir(), `${crypto.createHash("sha256").update(bytes).digest("hex")}${extension}`);
  await fs.promises.mkdir(getImagesDir(), { recursive: true });
  await fs.promises.writeFile(imagePath, bytes);
  return imagePath;
}

export async function deleteUnusedClipImages() {
  const names = await fs.promises.readdir(getImagesDir()).catch(() => []);
  if (!names.length) {
    return;
  }

  const drafts = listClipDrafts();
  const unused = names.filter((name) => !drafts.some((draft) => draft.includes(name)));
  await Promise.all(unused.map((name) => fs.promises.rm(path.join(getImagesDir(), name), { force: true })));
}

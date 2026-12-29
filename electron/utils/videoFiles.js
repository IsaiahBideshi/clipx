import fs from "fs";
import path from "path";
import { VIDEO_EXTENSIONS } from "./videoExtensions.js";

export function isSupportedVideoFile(filePath) {
  return VIDEO_EXTENSIONS.includes(path.extname(String(filePath || "")).toLowerCase());
}

export function isSkippableMediaDirectory(dirPath) {
  const name = path.basename(String(dirPath || "")).toLowerCase();
  return name === "thumbs" || name === "saved clips thumbs";
}

export async function renameWithRetry(from, to, beforeAttempt = async () => {}) {
  for (let attempt = 1; ; attempt++) {
    await beforeAttempt();
    try {
      return await fs.promises.rename(from, to);
    } catch (error) {
      if (attempt === 10 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

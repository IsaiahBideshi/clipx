import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { renameWithRetry } from "./videoFiles.js";

export function createPauseGate() {
  let paused = null;
  let resume = () => {};
  return {
    pause() {
      paused ??= new Promise((resolve) => {
        resume = resolve;
      });
    },
    resume() {
      resume();
      paused = null;
    },
    wait: () => paused,
  };
}

export async function downloadFile(url, filePath, { onProgress = () => {}, signal = null, gate = null } = {}) {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Download failed (${response.status})`);
  }

  const total = Number(response.headers.get("content-length")) || 0;
  let received = 0;
  const progress = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (total) {
        onProgress(Math.floor((received / total) * 100));
      }
      Promise.resolve(gate?.wait()).then(() => callback(null, chunk));
    },
  });

  const partPath = `${filePath}.${randomUUID()}.part`;
  try {
    await pipeline(Readable.fromWeb(response.body), progress, fs.createWriteStream(partPath));
    await renameWithRetry(partPath, filePath, async () => {
      await gate?.wait();
      signal?.throwIfAborted();
    });
  } catch (error) {
    await fs.promises.rm(partPath, { force: true });
    throw error;
  }
}

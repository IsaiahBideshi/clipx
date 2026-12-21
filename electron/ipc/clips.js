import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain } from "electron";

import { getClipData, renameClip, saveClip, uploadClip, deleteClip, deleteClipGroup, keepClipScreen, deleteClipBlob, extractClipTracks, getCachedClipTracks, ClipServiceError } from "../services/clipService.js";

import { createPauseGate, downloadFile } from "../utils/clipDownload.js";

const uploadControllers = new Map();
const downloads = new Map();
const approvedDownloads = new Map();

export function registerClipIpcHandlers() {
  ipcMain.handle("save-clip", async (_event, options) => {
    return await saveClip(options);
  });

  ipcMain.handle("rename-clip", async (_event, clipPath, newName) => {
    try {
      return { ok: true, ...(await renameClip(clipPath, newName)) };
    } catch (error) {
      if (error instanceof ClipServiceError) {
        return { ok: false, statusCode: error.statusCode, message: error.message };
      }
      throw error;
    }
  });

  ipcMain.handle("upload-clip", async (event, options) => {
    const controller = new AbortController();
    uploadControllers.set(options?.id, controller);
    try {
      return await uploadClip(app, options, (percent) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send("upload-clip:progress", { id: options?.id, percent });
        }
      }, controller.signal);
    } finally {
      uploadControllers.delete(options?.id);
    }
  });

  ipcMain.handle("cancel-upload", (_event, id) => {
    uploadControllers.get(id)?.abort();
  });

  ipcMain.handle("pick-download-path", async (event, { id, fileName }) => {
    const name = path.basename(String(fileName));
    const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      defaultPath: path.join(app.getPath("downloads"), name),
      filters: [{ name: "Videos", extensions: [path.extname(name).slice(1) || "mp4"] }],
    });
    if (result.canceled) {
      return null;
    }
    approvedDownloads.set(id, { sender: event.sender, filePath: result.filePath });
    return result.filePath;
  });

  ipcMain.handle("download-clip", async (event, { id, url }) => {
    const approved = approvedDownloads.get(id);
    approvedDownloads.delete(id);
    if (approved?.sender !== event.sender) {
      return { ok: false };
    }
    const { filePath } = approved;
    const controller = new AbortController();
    const gate = createPauseGate();
    downloads.set(id, { controller, gate });
    let lastPercent = null;
    try {
      await downloadFile(url, filePath, {
        signal: controller.signal,
        gate,
        onProgress: (percent) => {
          if (percent !== lastPercent && !event.sender.isDestroyed()) {
            lastPercent = percent;
            event.sender.send("download-clip:progress", { id, percent });
          }
        },
      });
      return { ok: true };
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, cancelled: true };
      }
      console.error("ClipX: Clip download failed:", error);
      return { ok: false };
    } finally {
      downloads.delete(id);
    }
  });

  ipcMain.handle("pause-download", (_event, id) => {
    downloads.get(id)?.gate.pause();
  });

  ipcMain.handle("resume-download", (_event, id) => {
    downloads.get(id)?.gate.resume();
  });

  ipcMain.handle("cancel-download", (_event, id) => {
    downloads.get(id)?.controller.abort();
    downloads.get(id)?.gate.resume();
  });

  ipcMain.handle("get-clip-data", async (_event, clipPath) => {
    return await getClipData(clipPath);
  });

  ipcMain.handle("delete-clip", async (_event, clipPath) => {
    return await deleteClip(clipPath);
  });

  ipcMain.handle("delete-clip-group", async (_event, clipPath) => {
    return await deleteClipGroup(clipPath);
  });

  ipcMain.handle("keep-clip-screen", async (_event, clipPath, screen) => {
    return await keepClipScreen(clipPath, screen);
  });

  ipcMain.handle("delete-clip-blob", async (_event, options) => {
    return await deleteClipBlob(options);
  });

  ipcMain.handle("clip-tracks:extract", async (_event, clipPath) => {
    return await extractClipTracks(clipPath);
  });

  ipcMain.handle("clip-tracks:cached", async (_event, clipPath) => {
    return await getCachedClipTracks(clipPath);
  });
}

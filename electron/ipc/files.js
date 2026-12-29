import { BrowserWindow, dialog, ipcMain } from "electron";

import { getMediaInfo } from "../utils/ffmpeg.js";
import { saveClipImage } from "../services/clipImageService.js";
import { listClipSounds, openSoundSearch, removeClipSound, saveClipSound } from "../services/clipSoundService.js";
import { searchGifs } from "../services/klipyService.js";
import { generateThumbnail, scanFolder, openInExplorer } from "../services/fileService.js";
import { addClipUpload, clipIndexEvents, getClipDraft, getClipGroup, getClipUploadIds, getLocalClip, getLocalClipSummary, getOriginalClip, getSavedClip, listLocalClips, markIndexedClipSeen, refreshLocalClipIndex, removeClipUpload, saveClipDraft } from "../services/clipIndexService.js";

let clipIndexForwarderRegistered = false;

function registerClipIndexForwarder() {
  if (clipIndexForwarderRegistered) {
    return;
  }

  clipIndexForwarderRegistered = true;
  clipIndexEvents.on("change", (event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send("local-clips:index-changed", event);
      }
    }
  });
}

export function registerFileIpcHandlers() {
  registerClipIndexForwarder();
  // ============= HANDLERS =============

  ipcMain.handle("pick-video-file", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openFile"],
      filters: [{ name: "Videos", extensions: ["mp4", "mkv", "mov"] }],
    });

    if (result.canceled) {
      return null;
    }

    return result.filePaths[0];
  });



  ipcMain.handle("pick-folder", async (event) => {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      properties: ["openDirectory"],
    });

    if (result.canceled) {
      return null;
    }

    return result.filePaths[0];
  });

  ipcMain.handle("open-in-explorer", async (_event, filePath) => {
    return await openInExplorer(filePath);
  });

  ipcMain.handle("scan-folder", async (_event, folderPath) => {
    return await scanFolder(folderPath);
  });

  ipcMain.handle("local-clips:list", async (_event, options) => {
    return listLocalClips(options);
  });

  ipcMain.handle("local-clips:summary", async (_event, options) => {
    return getLocalClipSummary(options);
  });

  ipcMain.handle("local-clips:refresh-index", async (_event, options) => {
    return await refreshLocalClipIndex(options);
  });

  ipcMain.handle("local-clips:get-group", async (_event, clipPath) => {
    return typeof clipPath === "string" ? getClipGroup(clipPath) : null;
  });

  ipcMain.handle("local-clips:get", async (_event, clipPath) => {
    return typeof clipPath === "string" ? getLocalClip(clipPath) : null;
  });

  ipcMain.handle("local-clips:get-original", async (_event, clipPath) => {
    return typeof clipPath === "string" ? getOriginalClip(clipPath) : null;
  });

  ipcMain.handle("local-clips:get-saved", async (_event, clipPath) => {
    return typeof clipPath === "string" ? getSavedClip(clipPath) : null;
  });

  ipcMain.handle("local-clips:mark-seen", async (_event, clipPath) => {
    if (typeof clipPath === "string") {
      markIndexedClipSeen(clipPath);
    }
  });

  ipcMain.handle("local-clips:get-frame-rate", async (_event, clipPath) => {
    return typeof clipPath === "string" ? (await getMediaInfo(clipPath)).frameRate : null;
  });

  ipcMain.handle("local-clips:get-draft", async (_event, clipPath) => {
    return typeof clipPath === "string" ? getClipDraft(clipPath) : null;
  });

  ipcMain.handle("save-clip-image", async (_event, bytes) => {
    return await saveClipImage(bytes);
  });

  ipcMain.handle("list-sounds", async () => {
    return listClipSounds();
  });

  ipcMain.handle("save-sound", async (_event, sound) => {
    return await saveClipSound(sound);
  });

  ipcMain.handle("remove-sound", async (_event, file) => {
    removeClipSound(file);
  });

  ipcMain.handle("open-sound-search", async (_event, query) => {
    await openSoundSearch(query);
  });

  ipcMain.handle("search-gifs", async (_event, query, page) => {
    return await searchGifs(query, page);
  });

  ipcMain.handle("local-clips:save-draft", async (_event, clipPath, draft) => {
    if (typeof clipPath === "string") {
      saveClipDraft(clipPath, draft);
    }
  });

  ipcMain.handle("local-clips:add-upload", async (_event, clipPath, clipId) => {
    if (typeof clipPath === "string" && typeof clipId === "string") {
      addClipUpload(clipPath, clipId);
    }
  });

  ipcMain.handle("local-clips:upload-ids", async () => getClipUploadIds());

  ipcMain.handle("local-clips:remove-upload", async (_event, clipId) => {
    if (typeof clipId === "string") {
      removeClipUpload(clipId);
    }
  });


  
  ipcMain.handle("get-thumbnail", async (_event, clipPath, baseFolder) => {
    if (typeof clipPath !== "string" || clipPath.length === 0) {
      throw new TypeError("get-thumbnail: clipPath must be a non-empty string");
    }

    return await generateThumbnail(clipPath);
  });
}

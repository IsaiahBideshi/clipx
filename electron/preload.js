const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("clipx", {
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  getFolderStorage: (folderPath) => ipcRenderer.invoke("get-folder-storage", folderPath),
  pickVideoFile: () => ipcRenderer.invoke("pick-video-file"),
  getFilePath: (file) => webUtils.getPathForFile(file),
  scanFolder: (folderPath) => ipcRenderer.invoke("scan-folder", folderPath),
  listLocalClips: (options) => ipcRenderer.invoke("local-clips:list", options),
  getLocalClipSummary: (options) => ipcRenderer.invoke("local-clips:summary", options),
  refreshLocalClipIndex: (options) => ipcRenderer.invoke("local-clips:refresh-index", options),
  onLocalClipIndexChanged: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (error) {
        console.error("ClipX: Local clip index callback failed:", error);
      }
    };

    ipcRenderer.on("local-clips:index-changed", listener);
    return () => ipcRenderer.removeListener("local-clips:index-changed", listener);
  },
  getThumbnail: (videoPath, thumbsDir) => ipcRenderer.invoke("get-thumbnail", videoPath, thumbsDir),
  openInExplorer: (filePath) => ipcRenderer.invoke("open-in-explorer", filePath),
  getTaglist: () => ipcRenderer.invoke("get-taglist"),
  saveTaglist: (taglist) => ipcRenderer.invoke("save-taglist", taglist),
  searchGames: (query) => ipcRenderer.invoke("search-games", query),
  getOptions: () => ipcRenderer.invoke("get-options"),
  saveOptions: (options) => ipcRenderer.invoke("save-options", options),
  onOptionsChanged: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (error) {
        console.error("ClipX: Options changed callback failed:", error);
      }
    };

    ipcRenderer.on("options:changed", listener);
    return () => ipcRenderer.removeListener("options:changed", listener);
  },
  getLaunchAtStartup: () => ipcRenderer.invoke("get-launch-at-startup"),
  setLaunchAtStartup: (enabled) => ipcRenderer.invoke("set-launch-at-startup", enabled),
  getAdminState: () => ipcRenderer.invoke("get-admin-state"),
  exportLogs: () => ipcRenderer.invoke("logs:export"),
  saveClip: (clipInfo) => ipcRenderer.invoke("save-clip", clipInfo),
  cancelSave: (id) => ipcRenderer.invoke("cancel-save", id),
  onSaveProgress: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (error) {
        console.error("ClipX: Save progress callback failed:", error);
      }
    };

    ipcRenderer.on("save-clip:progress", listener);
    return () => ipcRenderer.removeListener("save-clip:progress", listener);
  },
  uploadClip: (clipInfo) => ipcRenderer.invoke("upload-clip", clipInfo),
  cancelUpload: (id) => ipcRenderer.invoke("cancel-upload", id),
  onUploadProgress: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (error) {
        console.error("ClipX: Upload progress callback failed:", error);
      }
    };

    ipcRenderer.on("upload-clip:progress", listener);
    return () => ipcRenderer.removeListener("upload-clip:progress", listener);
  },
  areCaptionsInstalled: () => ipcRenderer.invoke("captions-installed"),
  createCaptions: (options) => ipcRenderer.invoke("create-captions", options),
  cancelCaptions: (id) => ipcRenderer.invoke("cancel-captions", id),
  onCaptionsProgress: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (error) {
        console.error("ClipX: Captions progress callback failed:", error);
      }
    };

    ipcRenderer.on("create-captions:progress", listener);
    return () => ipcRenderer.removeListener("create-captions:progress", listener);
  },
  pickDownloadPath: (options) => ipcRenderer.invoke("pick-download-path", options),
  downloadClip: (options) => ipcRenderer.invoke("download-clip", options),
  pauseDownload: (id) => ipcRenderer.invoke("pause-download", id),
  resumeDownload: (id) => ipcRenderer.invoke("resume-download", id),
  cancelDownload: (id) => ipcRenderer.invoke("cancel-download", id),
  onDownloadProgress: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (error) {
        console.error("ClipX: Download progress callback failed:", error);
      }
    };

    ipcRenderer.on("download-clip:progress", listener);
    return () => ipcRenderer.removeListener("download-clip:progress", listener);
  },
  deleteClipBlob: (options) => ipcRenderer.invoke("delete-clip-blob", options),
  renameClip: (clipPath, newName) => ipcRenderer.invoke("rename-clip", clipPath, newName),
  deleteClip: (clipPath) => ipcRenderer.invoke("delete-clip", clipPath),
  deleteClipGroup: (clipPath) => ipcRenderer.invoke("delete-clip-group", clipPath),
  keepClipScreen: (clipPath, screen) => ipcRenderer.invoke("keep-clip-screen", clipPath, screen),
  getGameData: (gameId) => ipcRenderer.invoke("get-game-data", gameId),
  signInWithGoogle: () => ipcRenderer.invoke("sign-in-with-google"),
  authStorageGet: (key) => ipcRenderer.invoke("auth-storage-get", key),
  authStorageSet: (key, value) => ipcRenderer.invoke("auth-storage-set", key, value),
  authStorageRemove: (key) => ipcRenderer.invoke("auth-storage-remove", key),
  getUpdateState: () => ipcRenderer.invoke("updates:get-state"),
  checkForUpdates: () => ipcRenderer.invoke("updates:check"),
  installUpdate: () => ipcRenderer.invoke("updates:install"),
  windowControls: {
    getState: () => ipcRenderer.invoke("window:get-state"),
    minimize: () => ipcRenderer.invoke("window:minimize"),
    toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
    toggleFullScreen: () => ipcRenderer.invoke("window:toggle-fullscreen"),
    close: () => ipcRenderer.invoke("window:close"),
    onStateChanged: (callback) => {
      if (typeof callback !== "function") {
        return () => {};
      }

      const listener = (_event, state) => {
        try {
          callback(state);
        } catch (error) {
          console.error("ClipX: Window state callback failed:", error);
        }
      };
      ipcRenderer.on("window:state-changed", listener);
      return () => ipcRenderer.removeListener("window:state-changed", listener);
    },
  },
  onUpdateState: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, state) => {
      try {
        callback(state);
      } catch (error) {
        console.error("ClipX: Update state callback failed:", error);
      }
    };
    ipcRenderer.on("updates:state", listener);
    return () => ipcRenderer.removeListener("updates:state", listener);
  },
  getClippingState: () => ipcRenderer.invoke("clipping:get-state"),
  identifyScreens: () => ipcRenderer.invoke("clipping:identify-screens"),
  getAppIcon: (exe) => ipcRenderer.invoke("clipping:get-app-icon", exe),
  setDetectedGame: (game) => ipcRenderer.invoke("clipping:set-game", game),
  listMicrophones: () => ipcRenderer.invoke("clipping:list-microphones"),
  listRunningApps: () => ipcRenderer.invoke("clipping:list-running-apps"),
  listGameAssignments: () => ipcRenderer.invoke("clipping:list-game-assignments"),
  assignGame: (exe, game) => ipcRenderer.invoke("clipping:assign-game", exe, game),
  excludeGame: (exe) => ipcRenderer.invoke("clipping:exclude-game", exe),
  removeGameAssignment: (exe) => ipcRenderer.invoke("clipping:remove-game-assignment", exe),
  getClipGroup: (clipPath) => ipcRenderer.invoke("local-clips:get-group", clipPath),
  getLocalClip: (clipPath) => ipcRenderer.invoke("local-clips:get", clipPath),
  getOriginalClip: (clipPath) => ipcRenderer.invoke("local-clips:get-original", clipPath),
  getSavedClip: (clipPath) => ipcRenderer.invoke("local-clips:get-saved", clipPath),
  markLocalClipSeen: (clipPath) => ipcRenderer.invoke("local-clips:mark-seen", clipPath),
  getFrameRate: (clipPath) => ipcRenderer.invoke("local-clips:get-frame-rate", clipPath),
  getClipDraft: (clipPath) => ipcRenderer.invoke("local-clips:get-draft", clipPath),
  saveClipImage: (bytes) => ipcRenderer.invoke("save-clip-image", bytes),
  listSounds: () => ipcRenderer.invoke("list-sounds"),
  saveSound: (sound) => ipcRenderer.invoke("save-sound", sound),
  removeSound: (file) => ipcRenderer.invoke("remove-sound", file),
  openSoundSearch: (query) => ipcRenderer.invoke("open-sound-search", query),
  searchGifs: (query, page) => ipcRenderer.invoke("search-gifs", query, page),
  saveClipDraft: (clipPath, draft) => ipcRenderer.invoke("local-clips:save-draft", clipPath, draft),
  addClipUpload: (clipPath, clipId) => ipcRenderer.invoke("local-clips:add-upload", clipPath, clipId),
  removeClipUpload: (clipId) => ipcRenderer.invoke("local-clips:remove-upload", clipId),
  getClipUploadIds: () => ipcRenderer.invoke("local-clips:upload-ids"),
  extractClipTracks: (clipPath) => ipcRenderer.invoke("clip-tracks:extract", clipPath),
  getCachedClipTracks: (clipPath) => ipcRenderer.invoke("clip-tracks:cached", clipPath),
  onClippingState: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, state) => {
      try {
        callback(state);
      } catch (error) {
        console.error("ClipX: Clipping state callback failed:", error);
      }
    };
    ipcRenderer.on("clipping:state", listener);
    return () => ipcRenderer.removeListener("clipping:state", listener);
  },
  onClippingProblem: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, problem) => {
      try {
        callback(problem);
      } catch (error) {
        console.error("ClipX: Clipping problem callback failed:", error);
      }
    };
    ipcRenderer.on("clipping:problem", listener);
    return () => ipcRenderer.removeListener("clipping:problem", listener);
  },
  previewToast: () => ipcRenderer.invoke("clipping:preview-toast"),
  startRecording: () => ipcRenderer.invoke("clipping:start-recording"),
  stopRecording: () => ipcRenderer.invoke("clipping:stop-recording"),
  pauseRecording: () => ipcRenderer.invoke("clipping:pause-recording"),
  resumeRecording: () => ipcRenderer.invoke("clipping:resume-recording"),
  onToast: (callback) => {
    if (typeof callback !== "function") {
      return () => {};
    }

    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (error) {
        console.error("ClipX: Toast callback failed:", error);
      }
    };
    ipcRenderer.on("toast:show", listener);
    return () => ipcRenderer.removeListener("toast:show", listener);
  },
});

import { getStoredOptions, hasSingleInstanceLock, isDev } from "./startup.js";
import { app, BrowserWindow, Menu, protocol, Tray, ipcMain } from "electron";
import http from "http";
import fs from "fs";
import path from "path";
import "dotenv/config";
import { fileURLToPath } from "url";

import { registerClipIpcHandlers } from "./ipc/clips.js";
import { registerFileIpcHandlers } from "./ipc/files.js";
import { registerSettingsIpcHandlers } from "./ipc/settings.js";
import { registerClipxProtocol } from "./services/fileService.js";
import { deleteUnusedClipImages } from "./services/clipImageService.js";
import { deleteUnusedClipSounds } from "./services/clipSoundService.js";
import { closeClipIndexService } from "./services/clipIndexService.js";
import { registerGoogleAuthIpcHandlers } from "./ipc/googleAuth.js";
import { registerAuthStorageIpcHandlers } from "./ipc/authStorage.js";
import { initializeUpdates, scheduleUpdateChecks, startVersionPolling, checkForUpdatesAndInstall } from "./services/updateService.js";
import { registerUpdateIpcHandlers } from "./ipc/update.js";
import { registerWindowControlIpcHandlers } from "./services/menuBarService.js";
import { registerClippingIpcHandlers } from "./ipc/clipping.js";
import { applyClippingOptions, finishSaving, isSaving, stopClipping } from "./services/obsService.js";



const __dirname = path.dirname(fileURLToPath(import.meta.url));
let appIcon = path.join(__dirname, "assets", "clipx_icon.ico");
const appName = isDev ? "ClipX Dev" : "ClipX";
const devServerUrl = process.env.ELECTRON_RENDERER_URL || "http://localhost:5173";
const distPath = path.join(app.getAppPath(), "dist");
const STARTUP_MINIMIZED_ARG = "--clipx-startup-minimized";
let rendererServer = null;
export let mainWindow = null;
let updateWindow = null;
let tray = null;
let isQuitting = false;
let shouldMaximizeOnFirstShow = false;

const STATIC_MIME_TYPES = {
  ".html": "text/html; charset=UTF-8",
  ".js": "text/javascript; charset=UTF-8",
  ".mjs": "text/javascript; charset=UTF-8",
  ".css": "text/css; charset=UTF-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=UTF-8",
  ".map": "application/json; charset=UTF-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] || "application/octet-stream";
}

async function startRendererServer() {
  if (rendererServer) {
    return rendererServer.url;
  }

  const server = http.createServer((req, res) => {
    if (!req.url || (req.method !== "GET" && req.method !== "HEAD")) {
      res.writeHead(405);
      res.end();
      return;
    }

    const requestUrl = new URL(req.url, "http://127.0.0.1");
    let pathname = decodeURIComponent(requestUrl.pathname || "/");

    if (pathname === "/") {
      pathname = "/index.html";
    }

    const relativePath = pathname.replace(/^\/+/, "");
    let filePath = path.normalize(path.join(distPath, relativePath));

    if (!filePath.toLowerCase().startsWith(distPath.toLowerCase())) {
      filePath = path.join(distPath, "index.html");
    }

    if (!fs.existsSync(filePath)) {
      filePath = path.join(distPath, "index.html");
    }

    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, "index.html");
    }

    const contentType = getContentType(filePath);
    res.writeHead(200, { "Content-Type": contentType });

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on("error", (error) => {
      console.error("ClipX: Failed to serve", filePath, error);
      res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });

  const url = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });

  rendererServer = { server, url };
  return url;
}

function stopRendererServer() {
  if (rendererServer?.server) {
    rendererServer.server.close();
    rendererServer = null;
  }
}

function shouldMinimizeToTrayOnClose() {
  return getStoredOptions().minimizeToTrayOnClose === true;
}

function ensureTray() {
  if (tray) {
    return tray;
  }

  tray = new Tray(appIcon);
  tray.setToolTip(appName);
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: `Show ${appName}`,
      click: () => {
        showMainWindow();
      },
    },
    {
      type: "separator",
    },
    {
      label: `Quit ${appName}`,
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]));
  tray.on("click", () => {
    showMainWindow();
  });

  return tray;
}

async function showMainWindow() {
  if (updateWindow) {
    updateWindow.show();
    updateWindow.focus();
    return;
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    await createWindow();
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }

  if (shouldMaximizeOnFirstShow && !mainWindow.isMaximized()) {
    mainWindow.maximize();
    shouldMaximizeOnFirstShow = false;
  }

  mainWindow.show();
  mainWindow.focus();
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: "clipx",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  {
    scheme: "clipx-video",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);



async function createWindow({ show = true } = {}) {
  const win = new BrowserWindow({
    width: 1500,
    height: 850,
    show,
    fullscreenable: true,
    icon: appIcon,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;

  const sendWindowState = () => {
    if (win.isDestroyed()) {
      return;
    }

    win.webContents.send("window:state-changed", {
      maximized: win.isMaximized(),
      fullscreen: win.isFullScreen(),
    });
  };

  win.on("maximize", sendWindowState);
  win.on("unmaximize", sendWindowState);
  win.on("enter-full-screen", sendWindowState);
  win.on("leave-full-screen", sendWindowState);

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
      shouldMaximizeOnFirstShow = false;
    }
  });

  win.on("close", (event) => {
    if (isQuitting) {
      setTimeout(() => {
        if (BrowserWindow.getAllWindows().some((window) => !window.isDestroyed())) {
          isQuitting = false;
        }
      }, 0);
      return;
    }

    if (!shouldMinimizeToTrayOnClose()) {
      return;
    }

    event.preventDefault();
    event.clipxMinimizedToTray = true;
    ensureTray();
    win.hide();
  });

  // Support the browser Fullscreen API (used by YouTube's fullscreen button)
  win.webContents.on("enter-html-full-screen", () => {
    win.setFullScreen(true);
  });
  win.webContents.on("leave-html-full-screen", () => {
    win.setFullScreen(false);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    // Open all links in the user's default browser
    return { action: "deny" };
  });

  if (show) {
    win.maximize();
  } else {
    shouldMaximizeOnFirstShow = true;
  }

  if (isDev) {
    try {
      await win.loadURL(devServerUrl);
      return win;
    } catch (error) {
      console.warn(`Failed to load dev URL (${devServerUrl}), falling back to dist build.`, error);
    }
  }

  const rendererUrl = await startRendererServer();
  await win.loadURL(rendererUrl);
  return win;
}

function createUpdateWindow() {
  const win = new BrowserWindow({
    width: 380,
    height: 130,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: "#1e1f22",
    icon: appIcon,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  updateWindow = win;

  win.on("closed", () => {
    if (updateWindow === win) {
      updateWindow = null;
    }
  });

  void win.loadFile(path.join(__dirname, "updateWindow.html"));
}

function registerIpcHandlers() {
  registerWindowControlIpcHandlers();
  registerAuthStorageIpcHandlers();
  registerFileIpcHandlers();
  registerSettingsIpcHandlers();
  registerClipIpcHandlers();
  registerGoogleAuthIpcHandlers();
  registerUpdateIpcHandlers();
  registerClippingIpcHandlers();
}

app.setAppUserModelId("com.isaiah.clipx");
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (app.isReady()) {
      showMainWindow();
      return;
    }

    app.whenReady().then(() => showMainWindow());
  });

  app.whenReady().then(async () => {
    const launchMinimized = process.argv.includes(STARTUP_MINIMIZED_ARG);
    registerClipxProtocol(protocol);
    registerIpcHandlers();
    initializeUpdates();
    if (isDev) {
      const devIcon = await app.getFileIcon(process.execPath, { size: "normal" }).catch(() => null);
      if (devIcon && !devIcon.isEmpty()) {
        appIcon = devIcon;
      }
    }
    ensureTray();
    deleteUnusedClipImages().catch((error) => console.error("ClipX: Failed to delete unused clip images:", error));
    deleteUnusedClipSounds().catch((error) => console.error("ClipX: Failed to delete unused clip sounds:", error));
    const updateInstalled = await checkForUpdatesAndInstall({ onDownloadStart: createUpdateWindow });
    if (updateInstalled) {
      return;
    }
    await createWindow({ show: !launchMinimized || Boolean(updateWindow) });
    updateWindow?.close();
    void applyClippingOptions(getStoredOptions());
    scheduleUpdateChecks();
    startVersionPolling();
  });
}

app.on("activate", () => {
  showMainWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", (event) => {
  isQuitting = true;
  if (isSaving()) {
    event.preventDefault();
    void finishSaving().finally(() => app.quit());
  }
});

app.on("will-quit", () => {
  stopClipping();
  closeClipIndexService();
  stopRendererServer();
});

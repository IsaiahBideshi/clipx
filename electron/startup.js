import { app } from "electron";
import fs from "fs";
import path from "path";

import { startLogging } from "./services/logService.js";
import { canElevate, isElevated, relaunchAsAdmin } from "./utils/admin.js";

export const isDev = !app.isPackaged;
if (isDev) {
  app.setPath("userData", path.join(app.getPath("appData"), "clipx-dev"));
}

export function getStoredOptions() {
  try {
    const data = fs.readFileSync(path.join(app.getPath("appData"), "clipx", "options.json"), "utf-8");
    return data.trim() ? JSON.parse(data) : {};
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.error("ClipX: Failed to read options.json:", error);
    }
    return {};
  }
}

const relaunchArgs = process.defaultApp ? [app.getAppPath(), ...process.argv.slice(2)] : process.argv.slice(1);
const relaunchedAsAdmin = getStoredOptions().runAsAdmin === true
  && !isElevated()
  && canElevate()
  && relaunchAsAdmin(process.execPath, relaunchArgs);

export const hasSingleInstanceLock = !relaunchedAsAdmin && app.requestSingleInstanceLock();
if (hasSingleInstanceLock) {
  startLogging();
}

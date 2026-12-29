import { ipcMain } from "electron";

import {
  getAppIcon,
  getClippingState,
  identifyScreens,
  pauseRecording,
  previewToast,
  resumeRecording,
  setDetectedGame,
  startRecording,
  stopRecording,
} from "../services/obsService.js";
import {
  assignGameToExe,
  excludeGame,
  listGameAssignments,
  listRunningApps,
  removeGameAssignment,
} from "../services/gameDetectionService.js";
import { listMicrophones } from "../utils/audioSessions.js";

export function registerClippingIpcHandlers() {
  ipcMain.handle("clipping:get-state", () => getClippingState());
  ipcMain.handle("clipping:identify-screens", () => identifyScreens());
  ipcMain.handle("clipping:get-app-icon", (_event, exe) => getAppIcon(String(exe || "")));
  ipcMain.handle("clipping:set-game", (_event, game) => setDetectedGame(game));
  ipcMain.handle("clipping:preview-toast", () => previewToast());
  ipcMain.handle("clipping:start-recording", () => startRecording());
  ipcMain.handle("clipping:stop-recording", () => stopRecording());
  ipcMain.handle("clipping:pause-recording", () => pauseRecording());
  ipcMain.handle("clipping:resume-recording", () => resumeRecording());
  ipcMain.handle("clipping:list-microphones", () => listMicrophones());
  ipcMain.handle("clipping:list-running-apps", () => listRunningApps());
  ipcMain.handle("clipping:list-game-assignments", () => listGameAssignments());
  ipcMain.handle("clipping:assign-game", (_event, exe, game) => assignGameToExe(String(exe || ""), game));
  ipcMain.handle("clipping:exclude-game", (_event, exe) => excludeGame(String(exe || "")));
  ipcMain.handle("clipping:remove-game-assignment", (_event, exe) => removeGameAssignment(String(exe || "")));
}

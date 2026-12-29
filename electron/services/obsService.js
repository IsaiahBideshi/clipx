import { app, BrowserWindow, screen } from "electron";
import { execFile, spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import net from "net";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { promisify } from "util";

import { getCachedThumbnailPath, getClipGroup, keepUploadsDuring, markIndexedClipMissing, upsertIndexedClip } from "./clipIndexService.js";
import { getCurrentGame, getGameForClip, setGameForCurrentExe, startGameDetection, stopGameDetection } from "./gameDetectionService.js";
import { findProcessPath, getForegroundWindow, listProcesses } from "../utils/foregroundWindow.js";
import { listAudioSessionPids, listMicrophones } from "../utils/audioSessions.js";
import { OBS_PLUGIN_NAME, PROCESS_AUDIO_INPUT_KIND, installObsPlugin } from "../utils/obsPlugin.js";
import { watchCrashReports } from "../utils/crashReports.js";
import { isHotkeyDown, parseAccelerator } from "../utils/accelerator.js";
import { isKeyDown } from "../utils/keyState.js";
import {
  KEYFRAME_PADDING_SECONDS,
  OBS_PROFILE_NAME,
  OBS_VERSION,
  OBS_ZIP_SHA256,
  OBS_ZIP_URL,
  buildObsConfigFiles,
  obsAuth,
  pickEncoder,
} from "../utils/obsConfig.js";
import {
  DESKTOP_TRACK,
  MIC_TRACK,
  findMicrophone,
  findMonitorItem,
  getDuplicateScreen,
  getFollowScreens,
  getRecordingOptions,
  numberScreens,
  pickFollowScreen,
  getRecTracks,
  pickAudioProcesses,
  planRecorders,
  toAudioTrackMap,
} from "../utils/recordingPlan.js";
import { CLIP_MANIFEST_NAME, buildClipManifest, describeClip, getAudioTrackNames, getClipName, keepManifestFile } from "../utils/clipManifest.js";
import { copyScreenAudio } from "../utils/screenAudio.js";
import { extractClipTracks } from "./clipService.js";
import { buildAppTracks } from "./appTrackService.js";
import { APP_SAMPLE_RATE } from "../utils/appTracks.js";
import { showToast } from "./toastService.js";

const execFileAsync = promisify(execFile);

const REPLAYS_DIR_NAME = "ClipX Replays";
const STAGING_DIR_NAME = ".recording";
const RECORDERS_DIR_NAME = "recorders";
const DISPLAY_INPUT_NAME = "ClipX Display";
const DESKTOP_AUDIO_INPUT_NAME = "ClipX Desktop Audio";
const MIC_INPUT_NAME = "ClipX Microphone";
const APP_LIST_INPUT_NAME = "ClipX App List";
const LEGACY_TRACK_INPUT_PREFIX = "ClipX Track ";
const OTHER_APP_INPUT_PREFIX = "ClipX Other App ";
const AUDIO_SYNC_INTERVAL_MS = 5000;
const CONNECT_TIMEOUT_MS = 30 * 1000;
const CONNECT_RETRY_MS = 500;
const SAVE_TIMEOUT_MS = 20 * 1000;
const RECORD_STOP_TIMEOUT_MS = 2 * 60 * 1000;
const APP_AUDIO_TIMEOUT_MS = 30 * 1000;
const APP_AUDIO_DIR_PREFIX = "clipx-app-audio-";
const FOLLOW_INTERVAL_MS = 500;
const HOTKEY_POLL_MS = 25;
const IDENTIFY_DURATION_MS = 2500;
const EVENT_SUBSCRIPTIONS = (1 << 6) | (1 << 9);

const LOW_DISK_BYTES = 5 * 1024 ** 3;

let latestState = { status: "off" };
let clipsDriveLow = false;
let hotkeyError = null;
let hotkeyTimer = null;
let appliedOptions = null;
let requestedOptions = null;
let startupController = null;
let followTimer = null;
let audioSyncTimer = null;
let savingClip = null;
let storedOptions = {};
let recordingWanted = false;
let activeRecording = null;
let watchingDisplays = false;
let applyQueue = Promise.resolve();
const recorders = new Map();
const capturedApps = new Map();
const savedAppAudio = new Map();
const pendingClips = [];
let pausedFrames = 0;
const finishingClips = new Set();

function getScreens() {
  const primaryId = screen.getPrimaryDisplay().id;
  return numberScreens(screen.getAllDisplays().map((display) => {
    const bounds = screen.dipToScreenRect(null, display.bounds);
    return {
      id: display.id,
      label: display.label || "",
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      primary: display.id === primaryId,
    };
  }));
}

function getSnapshot() {
  return {
    ...latestState,
    hotkeyError,
    screens: getScreens(),
    primaryScreenId: recorders.get("main")?.screenId ?? null,
    recorderCount: recorders.size,
    recordings: [...recorders.values()].map((recorder) => ({ role: recorder.plan.role, screenId: recorder.plan.screenId })),
    game: getCurrentGame(),
    pendingClips,
    clipping: Boolean(appliedOptions?.clipping),
    recordingStatus: activeRecording?.status || null,
  };
}

function sendToWindows(channel, payload) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload);
    }
  }
}

function emitClippingState(state) {
  latestState = state;
  sendToWindows("clipping:state", getSnapshot());
}

async function checkClipsDrive(folder) {
  try {
    const { bavail, bsize } = await fs.promises.statfs(folder);
    const free = bavail * bsize;
    const low = free < LOW_DISK_BYTES;
    if (low && !clipsDriveLow) {
      sendToWindows("clipping:problem", {
        id: "disk",
        title: "Your clips drive is almost full",
        detail: `${(free / 1024 ** 3).toFixed(1)} GB left, so new clips may fail to save.`,
      });
    }
    clipsDriveLow = low;
  } catch (error) {
    console.error("ClipX: Failed to check the clips drive's free space:", error);
  }
}

function notify(kind, title, detail) {
  if (kind === "failed") {
    sendToWindows("clipping:problem", { id: title, title, detail });
  }

  const options = requestedOptions || getRecordingOptions({});
  const screenId = recorders.get("main")?.screenId;
  const display = screen.getAllDisplays().find((candidate) => candidate.id === screenId)
    || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  showToast({
    display,
    corner: options.clipToastCorner,
    visible: kind === "failed" || options.clipToastEnabled,
    sound: kind === "saved" && options.clipSoundEnabled,
    volume: options.clipSoundVolume,
    kind,
    title,
    detail,
  }).catch((error) => console.error("ClipX: Failed to show the clip notification:", error));
}

function getObsDir() {
  return path.join(app.getPath("userData"), "obs");
}

function getInstallRoot() {
  return path.join(getObsDir(), OBS_VERSION);
}

function getObsExePath() {
  return path.join(getInstallRoot(), "bin", "64bit", "obs64.exe");
}

function getRecorderRoot(key) {
  return path.join(getObsDir(), RECORDERS_DIR_NAME, key);
}

function getRecorderConfigDir(key) {
  return path.join(getRecorderRoot(key), "config", "obs-studio");
}

function getCrashReportsDir(key) {
  return path.join(getRecorderConfigDir(key), "crashes");
}

async function ensureObsInstalled(signal) {
  if (fs.existsSync(getObsExePath())) {
    return;
  }

  const obsDir = getObsDir();
  const zipPath = path.join(obsDir, "download.zip");
  const extractDir = path.join(obsDir, `tmp-${OBS_VERSION}`);
  await fs.promises.mkdir(obsDir, { recursive: true });
  console.info(`ClipX: Downloading OBS ${OBS_VERSION}.`);
  emitClippingState({ status: "installing", progress: 0 });

  const response = await fetch(OBS_ZIP_URL, { signal });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download OBS (${response.status}).`);
  }

  const totalBytes = Number(response.headers.get("content-length")) || 0;
  const hash = crypto.createHash("sha256");
  let receivedBytes = 0;
  let lastProgress = 0;

  await pipeline(
    Readable.fromWeb(response.body),
    async function* (source) {
      for await (const chunk of source) {
        hash.update(chunk);
        receivedBytes += chunk.length;
        const progress = totalBytes ? Math.floor((receivedBytes / totalBytes) * 100) : 0;
        if (progress !== lastProgress) {
          lastProgress = progress;
          emitClippingState({ status: "installing", progress });
        }
        yield chunk;
      }
    },
    fs.createWriteStream(zipPath),
    { signal },
  );
  signal.throwIfAborted();

  if (hash.digest("hex") !== OBS_ZIP_SHA256) {
    await fs.promises.rm(zipPath, { force: true });
    throw new Error("The OBS download was corrupted. Try again.");
  }

  emitClippingState({ status: "installing", progress: 100 });
  await fs.promises.rm(extractDir, { recursive: true, force: true });
  await fs.promises.mkdir(extractDir, { recursive: true });
  const tarPath = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  await execFileAsync(tarPath, ["-xf", zipPath, "-C", extractDir], { signal });
  await fs.promises.rm(getInstallRoot(), { recursive: true, force: true });
  await fs.promises.rename(extractDir, getInstallRoot());
  await fs.promises.rm(zipPath, { force: true });

  for (const entry of await fs.promises.readdir(obsDir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== OBS_VERSION && entry.name !== RECORDERS_DIR_NAME) {
      await fs.promises.rm(path.join(obsDir, entry.name), { recursive: true, force: true });
    }
  }

  if (!fs.existsSync(getObsExePath())) {
    throw new Error("OBS was not installed correctly.");
  }
}

async function prepareRecorderRoot(key) {
  const root = getRecorderRoot(key);
  await fs.promises.mkdir(path.join(root, "bin", "64bit"), { recursive: true });

  for (const entry of await fs.promises.readdir(getInstallRoot())) {
    if (entry === "bin" || entry === "config") {
      continue;
    }
    const link = path.join(root, entry);
    await fs.promises.rm(link, { recursive: true, force: true });
    await fs.promises.symlink(path.join(getInstallRoot(), entry), link, "junction");
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function getEncoder() {
  const gpuInfo = await app.getGPUInfo("basic").catch(() => null);
  const gpu = gpuInfo?.gpuDevice?.find((device) => device.active) || gpuInfo?.gpuDevice?.[0];
  return pickEncoder(gpu?.vendorId);
}

async function writeRecorderConfig(recorder, options, connection, encoder) {
  const configDir = getRecorderConfigDir(recorder.key);
  const files = buildObsConfigFiles({
    ...connection,
    clipsDir: recorder.stagingDir,
    seconds: options.clipSeconds,
    encoder,
    canvas: recorder.plan.canvas,
    output: recorder.plan.output,
    fps: recorder.plan.fps,
    bitrate: recorder.plan.bitrate,
    recTracks: recorder.plan.audio ? getRecTracks(options.clipMic) : 1,
  });

  await fs.promises.mkdir(recorder.stagingDir, { recursive: true });
  await fs.promises.mkdir(getCrashReportsDir(recorder.key), { recursive: true });
  await fs.promises.rm(path.join(configDir, ".sentinel"), { recursive: true, force: true });
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(configDir, relativePath);
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, contents, "utf-8");
  }
}

function closeRecorderSocket(recorder) {
  recorder.socket?.close();
  recorder.socket = null;

  for (const { reject } of recorder.pending.values()) {
    reject(new Error("OBS disconnected."));
  }
  recorder.pending.clear();
}

function handleRecorderEvent(recorder, { eventType, eventData }) {
  if (eventType === "VendorEvent" && eventData.vendorName === OBS_PLUGIN_NAME) {
    if (eventData.eventType === "AudioSaved") {
      if (recorder.key === "main") {
        const key = toPathKey(eventData.eventData.replayPath);
        const waiter = savedAppAudio.get(key);
        if (typeof waiter === "function") {
          waiter(eventData.eventData.dir);
        } else {
          savedAppAudio.set(key, eventData.eventData.dir);
        }
      }
    } else {
      syncAudio();
    }
  }

  if (eventType === "ReplayBufferSaved") {
    recorder.saveWaiter?.resolve(eventData.savedReplayPath);
  }

  if (eventType === "RecordStateChanged" && eventData.outputState === "OBS_WEBSOCKET_OUTPUT_STOPPED") {
    if (recorder.recordWaiter) {
      recorder.recordWaiter.resolve(eventData.outputPath);
    } else if (isRecording() && activeRecording.status !== "stopping" && activeRecording.recorders.includes(recorder)) {
      console.error(`ClipX: OBS (${recorder.key}) stopped recording on its own.`);
      recorder.recordedPath = eventData.outputPath;
      void stopRecording();
    }
  }

  if (
    eventType === "ReplayBufferStateChanged" &&
    eventData.outputState === "OBS_WEBSOCKET_OUTPUT_STOPPED" &&
    latestState.status === "ready"
  ) {
    emitClippingState({ status: "error", message: "OBS stopped recording." });
  }
}

function openSocket(recorder, { port, password }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);

    ws.onerror = () => reject(new Error("Could not connect to OBS."));
    ws.onclose = () => {
      reject(new Error("OBS closed the connection."));
      if (recorder.socket === ws) {
        console.error(`ClipX: Lost the connection to OBS (${recorder.key}).`);
        handleObsLost("Lost the connection to OBS.");
      }
    };
    ws.onmessage = (event) => {
      const { op, d } = JSON.parse(event.data);

      if (op === 0) {
        ws.send(JSON.stringify({
          op: 1,
          d: {
            rpcVersion: 1,
            eventSubscriptions: EVENT_SUBSCRIPTIONS,
            authentication: d.authentication
              ? obsAuth(password, d.authentication.salt, d.authentication.challenge)
              : undefined,
          },
        }));
      } else if (op === 2) {
        recorder.socket = ws;
        resolve();
      } else if (op === 5) {
        handleRecorderEvent(recorder, d);
      } else if (op === 7) {
        const pending = recorder.pending.get(d.requestId);
        if (!pending) {
          return;
        }

        recorder.pending.delete(d.requestId);
        if (d.requestStatus.result) {
          pending.resolve(d.responseData || {});
        } else {
          pending.reject(new Error(d.requestStatus.comment || `${d.requestType} failed.`));
        }
      }
    };
  });
}

function recorderRequest(recorder, requestType, requestData = {}) {
  if (!recorder?.socket) {
    return Promise.reject(new Error("OBS is not connected."));
  }

  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    recorder.pending.set(requestId, { resolve, reject });
    recorder.socket.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
  });
}

async function connectRecorder(recorder, connection) {
  const deadline = Date.now() + CONNECT_TIMEOUT_MS;

  while (true) {
    try {
      if (!recorder.socket) {
        await openSocket(recorder, connection);
      }
      return await recorderRequest(recorder, "GetVersion");
    } catch (error) {
      if (!recorder.process || Date.now() > deadline) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_MS));
    }
  }
}

function getFollowTargetId(options) {
  if (options.clipFollow === "focus") {
    try {
      const foreground = getForegroundWindow();
      if (foreground?.rect.width > 0) {
        return screen.getDisplayMatching(screen.screenToDipRect(null, foreground.rect)).id;
      }
    } catch (error) {
      console.error("ClipX: Failed to read the focused window:", error);
    }
  }
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
}

async function pointRecorderAt(recorder, screenId) {
  const target = getScreens().find((candidate) => candidate.id === screenId);
  const item = target && findMonitorItem(recorder.monitorItems, target);
  if (!item) {
    return;
  }

  await recorderRequest(recorder, "SetInputSettings", {
    inputName: DISPLAY_INPUT_NAME,
    inputSettings: { monitor_id: item.itemValue },
  });
  if (recorder.screenId !== screenId) {
    recorder.screenSince = recorder.screenId === null ? 0 : Date.now();
  }
  recorder.screenId = screenId;
}

async function refreshMonitorItems(recorder) {
  const { propertyItems } = await recorderRequest(recorder, "GetInputPropertiesListPropertyItems", {
    inputName: DISPLAY_INPUT_NAME,
    propertyName: "monitor_id",
  });
  recorder.monitorItems = propertyItems;
}

async function setupAudio(recorder, options, ensureInput, existingInputs) {
  await ensureInput(DESKTOP_AUDIO_INPUT_NAME, "wasapi_output_capture");
  await recorderRequest(recorder, "SetInputAudioTracks", { inputName: DESKTOP_AUDIO_INPUT_NAME, inputAudioTracks: toAudioTrackMap(1, options.clipMic ? DESKTOP_TRACK : null) });

  await ensureInput(MIC_INPUT_NAME, "wasapi_input_capture");
  await recorderRequest(recorder, "SetInputMute", { inputName: MIC_INPUT_NAME, inputMuted: !options.clipMic });
  await recorderRequest(recorder, "SetInputAudioTracks", { inputName: MIC_INPUT_NAME, inputAudioTracks: toAudioTrackMap(1, MIC_TRACK) });
  await setVolumes(recorder, options);
  await syncMicrophone(recorder, options);

  for (const inputName of existingInputs) {
    if (inputName === APP_LIST_INPUT_NAME || inputName.startsWith(LEGACY_TRACK_INPUT_PREFIX)) {
      await recorderRequest(recorder, "RemoveInput", { inputName });
    } else if (inputName.startsWith(OTHER_APP_INPUT_PREFIX) && !options.clipAppTracks) {
      await recorderRequest(recorder, "RemoveInput", { inputName });
    } else if (inputName.startsWith(OTHER_APP_INPUT_PREFIX)) {
      await recorderRequest(recorder, "SetInputAudioTracks", { inputName, inputAudioTracks: toAudioTrackMap() });
    }
  }
}

async function setVolumes(recorder, options) {
  await recorderRequest(recorder, "SetInputVolume", { inputName: DESKTOP_AUDIO_INPUT_NAME, inputVolumeMul: options.clipDesktopVolume / 100 });
  await recorderRequest(recorder, "SetInputVolume", { inputName: MIC_INPUT_NAME, inputVolumeMul: options.clipMicVolume / 100 });
}

async function syncMicrophone(recorder, options) {
  try {
    const microphone = options.clipMicDevice ? findMicrophone(listMicrophones(), options.clipMicDevice) : null;
    const deviceId = microphone?.id || "default";
    if (recorder.micDeviceId === deviceId) {
      return;
    }

    recorder.micDeviceId = deviceId;
    await recorderRequest(recorder, "SetInputSettings", { inputName: MIC_INPUT_NAME, inputSettings: { device_id: deviceId } });
    console.info(`ClipX: Microphone set to ${microphone?.name || "the default device"}.`);
  } catch (error) {
    recorder.micDeviceId = null;
    console.error("ClipX: Failed to set the microphone:", error);
  }
}

async function syncAppCaptures(recorder) {
  const picked = pickAudioProcesses(listAudioSessionPids(), listProcesses());
  const wanted = new Map(picked.map((process) => [`${OTHER_APP_INPUT_PREFIX}${process.exeName} ${process.pid}`, process]));

  const { inputs } = await recorderRequest(recorder, "GetInputList");
  const existing = new Set(inputs.map((input) => input.inputName).filter((inputName) => inputName.startsWith(OTHER_APP_INPUT_PREFIX)));
  for (const inputName of existing) {
    if (!wanted.has(inputName)) {
      await recorderRequest(recorder, "RemoveInput", { inputName });
    }
  }

  const { currentProgramSceneName: sceneName } = await recorderRequest(recorder, "GetCurrentProgramScene");
  for (const [inputName, process] of wanted) {
    capturedApps.set(process.pid, { name: process.appName, exe: process.appExe });
    if (existing.has(inputName)) {
      continue;
    }

    await recorderRequest(recorder, "CreateInput", {
      sceneName,
      inputName,
      inputKind: PROCESS_AUDIO_INPUT_KIND,
      inputSettings: { pid: process.pid },
    });
    await recorderRequest(recorder, "SetInputAudioTracks", { inputName, inputAudioTracks: toAudioTrackMap() });
  }
}

function runOtherAppsSync() {
  const main = recorders.get("main");
  if (!main?.socket || latestState.status !== "ready") {
    return;
  }
  if (main.syncingOtherApps) {
    main.otherAppsSyncQueued = true;
    return;
  }

  main.syncingOtherApps = true;
  main.otherAppsSyncQueued = false;
  syncAppCaptures(main)
    .catch((error) => console.error("ClipX: Failed to update the app captures:", error))
    .finally(() => {
      main.syncingOtherApps = false;
      if (main.otherAppsSyncQueued) {
        runOtherAppsSync();
      }
    });
}

function syncAudio() {
  if (appliedOptions?.clipAppTracks) {
    runOtherAppsSync();
  }

  const main = recorders.get("main");
  if (appliedOptions?.clipMic && main?.socket && latestState.status === "ready") {
    void syncMicrophone(main, appliedOptions);
  }
}

async function setupRecorder(recorder, options) {
  const { inputs } = await recorderRequest(recorder, "GetInputList");
  const { currentProgramSceneName: sceneName } = await recorderRequest(recorder, "GetCurrentProgramScene");
  const existingInputs = new Set(inputs.map((input) => input.inputName));
  const ensureInput = async (inputName, inputKind, inputSettings = {}) => {
    if (!existingInputs.has(inputName)) {
      await recorderRequest(recorder, "CreateInput", { sceneName, inputName, inputKind, inputSettings });
      existingInputs.add(inputName);
    } else if (Object.keys(inputSettings).length) {
      await recorderRequest(recorder, "SetInputSettings", { inputName, inputSettings });
    }
  };

  await ensureInput(DISPLAY_INPUT_NAME, "monitor_capture");
  const { sceneItemId } = await recorderRequest(recorder, "GetSceneItemId", { sceneName, sourceName: DISPLAY_INPUT_NAME });
  await recorderRequest(recorder, "SetSceneItemTransform", {
    sceneName,
    sceneItemId,
    sceneItemTransform: {
      positionX: 0,
      positionY: 0,
      alignment: 5,
      boundsType: "OBS_BOUNDS_SCALE_INNER",
      boundsAlignment: 0,
      boundsWidth: recorder.plan.canvas.width,
      boundsHeight: recorder.plan.canvas.height,
    },
  });

  await refreshMonitorItems(recorder);
  await pointRecorderAt(recorder, recorder.plan.screenId ?? pickFollowScreen(
    getFollowScreens(getScreens(), options),
    getFollowTargetId(options),
    null,
  ));

  if (recorder.plan.audio) {
    await setupAudio(recorder, options, ensureInput, existingInputs);
  }
}

async function launchRecorder(recorder, options, encoder, signal) {
  await prepareRecorderRoot(recorder.key);
  const connection = {
    port: await getFreePort(),
    password: crypto.randomBytes(24).toString("base64url"),
  };
  await writeRecorderConfig(recorder, options, connection, encoder);
  signal.throwIfAborted();

  const child = spawn(getObsExePath(), [
    "--portable",
    "--multi",
    "--disable-updater",
    "--disable-missing-files-check",
    "--profile",
    OBS_PROFILE_NAME,
  ], { cwd: path.join(getRecorderRoot(recorder.key), "bin", "64bit"), stdio: "ignore", windowsHide: true });
  recorder.process = child;

  const onChildStopped = (reason) => {
    if (recorder.process === child) {
      console.error(`ClipX: OBS (${recorder.key}) stopped unexpectedly:`, reason);
      handleObsLost("OBS stopped unexpectedly.");
    }
  };
  child.on("exit", (code, signal) => onChildStopped({ code, signal }));
  child.on("error", onChildStopped);
  recorder.crashWatcher = watchCrashReports(getCrashReportsDir(recorder.key), (crashReport) => onChildStopped({ crashReport }));

  await connectRecorder(recorder, connection);
  await setupRecorder(recorder, options);
  await recorderRequest(recorder, "StartReplayBuffer");
}

async function launchRecorders(options, signal) {
  signal.throwIfAborted();
  emitClippingState({ status: "starting" });

  const plan = planRecorders(getScreens(), options);
  if (!plan.length) {
    throw new Error("Turn on at least one screen to record.");
  }

  const stagingRoot = path.join(options.clipsFolder, REPLAYS_DIR_NAME, STAGING_DIR_NAME);
  await fs.promises.rm(stagingRoot, { recursive: true, force: true });
  const encoder = await getEncoder();
  console.info("ClipX: Starting clipping:", {
    encoder,
    seconds: options.clipSeconds,
    mic: options.clipMic,
    appTracks: options.clipAppTracks,
    recorders: plan.map((recorder) => `${recorder.key} ${recorder.canvas.width}x${recorder.canvas.height} -> ${recorder.output.width}x${recorder.output.height} ${recorder.fps} fps ${recorder.bitrate} kbps`),
  });

  capturedApps.clear();
  savedAppAudio.clear();
  pausedFrames = 0;
  await removeAppAudioDumps();
  for (const recorderPlan of plan) {
    recorders.set(recorderPlan.key, {
      key: recorderPlan.key,
      plan: recorderPlan,
      stagingDir: path.join(stagingRoot, recorderPlan.key),
      process: null,
      crashWatcher: null,
      socket: null,
      pending: new Map(),
      screenId: recorderPlan.screenId,
      monitorItems: [],
      micDeviceId: null,
      saveWaiter: null,
      switching: false,
    });
  }

  await Promise.all([...recorders.values()].map((recorder) => launchRecorder(recorder, options, encoder, signal)));
  signal.throwIfAborted();

  if (recorders.get("main")?.plan.screenId === null) {
    startFollowing();
  }
  console.info("ClipX: Clipping is ready.");
  emitClippingState({ status: "ready" });
  void checkClipsDrive(options.clipsFolder);
  if (options.clipAppTracks || options.clipMic) {
    syncAudio();
    audioSyncTimer = setInterval(syncAudio, AUDIO_SYNC_INTERVAL_MS);
  }
}

function startFollowing() {
  stopFollowing();
  followTimer = setInterval(async () => {
    const main = recorders.get("main");
    if (!main || main.switching || latestState.status !== "ready") {
      return;
    }

    const next = pickFollowScreen(getFollowScreens(getScreens(), appliedOptions), getFollowTargetId(appliedOptions), main.screenId);
    if (next === main.screenId) {
      return;
    }

    main.switching = true;
    try {
      await pointRecorderAt(main, next);
      emitClippingState(latestState);
    } catch (error) {
      console.error("ClipX: Failed to switch the primary screen:", error);
    } finally {
      main.switching = false;
    }
  }, FOLLOW_INTERVAL_MS);
}

function stopFollowing() {
  clearInterval(followTimer);
  followTimer = null;
}

function stopObs() {
  if (recorders.size) {
    console.info("ClipX: Stopping clipping.");
  }
  startupController?.abort();
  startupController = null;
  stopFollowing();
  clearInterval(audioSyncTimer);
  audioSyncTimer = null;

  for (const recorder of recorders.values()) {
    const child = recorder.process;
    recorder.process = null;
    recorder.crashWatcher?.close();
    recorder.saveWaiter?.reject(new Error("Recording stopped."));
    recorder.recordWaiter?.reject(new Error("OBS stopped."));
    closeRecorderSocket(recorder);
    child?.kill();
  }
  recorders.clear();
}

function handleObsLost(message) {
  const wasReady = latestState.status === "ready";
  stopObs();
  emitClippingState({ status: "error", message });
  if (activeRecording?.status === "on" || activeRecording?.status === "paused") {
    activeRecording = null;
    notify("failed", "Recording failed", message);
    releaseRecorders();
  }

  if (wasReady && requestedOptions === appliedOptions && appliedOptions?.enabled) {
    queueApply(appliedOptions);
  }
}

function waitForSave(recorder, onRequested) {
  return new Promise((resolve, reject) => {
    let failed = false;
    const timer = setTimeout(() => {
      failed = true;
      recorder.saveWaiter = null;
      reject(new Error("OBS took too long to save the clip."));
    }, SAVE_TIMEOUT_MS);

    recorder.saveWaiter = {
      resolve: (savedPath) => {
        clearTimeout(timer);
        recorder.saveWaiter = null;
        resolve(savedPath);
      },
      reject: (error) => {
        failed = true;
        clearTimeout(timer);
        recorder.saveWaiter = null;
        reject(error);
      },
    };
    recorderRequest(recorder, "SaveReplayBuffer").then(() => {
      if (!failed) {
        onRequested?.();
      }
    }, (error) => recorder.saveWaiter?.reject(error));
  });
}

async function getUniqueDir(parentDir, name) {
  for (let attempt = 1; ; attempt++) {
    const dirName = attempt === 1 ? name : `${name} (${attempt})`;
    if (!fs.existsSync(path.join(parentDir, dirName))) {
      return dirName;
    }
  }
}

async function moveAudioToScreen(clipsFolder, primaryPath, screenFile) {
  const partPath = `${primaryPath}.part`;
  try {
    await copyScreenAudio(path.join(path.dirname(primaryPath), screenFile), primaryPath, partPath);

    const group = getClipGroup(primaryPath);
    const primary = group?.files.find((file) => file.role === "primary");
    const screenEntry = group?.files.find((file) => file.role === "secondary" && file.file === screenFile);
    if (primary?.file !== path.basename(primaryPath) || !screenEntry) {
      throw new Error("The clip changed while its audio was being moved.");
    }

    const thumbnailPath = getCachedThumbnailPath(primaryPath);
    await fs.promises.rename(partPath, primaryPath);
    try {
      if (thumbnailPath) {
        await fs.promises.rm(thumbnailPath, { force: true });
      }
      await fs.promises.rm(screenEntry.path);
      markIndexedClipMissing(screenEntry.path, { emitChange: true });
      const others = group.files.filter((file) => file !== primary && file !== screenEntry).map((file) => file.file);
      const manifest = keepManifestFile(group.manifest, screenFile, primary.file, others);
      await fs.promises.writeFile(path.join(group.path, CLIP_MANIFEST_NAME), JSON.stringify(manifest, null, 2), "utf-8");
    } finally {
      await upsertIndexedClip(clipsFolder, primaryPath, { emitChange: true });
    }
  } catch (error) {
    console.error("ClipX: Failed to move the clip's audio to its screen file:", error);
    await fs.promises.rm(partPath, { force: true }).catch(() => {});
  }
}

function toPathKey(filePath) {
  return path.normalize(String(filePath || "")).toLowerCase();
}

function waitForAppAudio(savedPath) {
  const key = toPathKey(savedPath);
  const saved = savedAppAudio.get(key);
  if (typeof saved === "string") {
    savedAppAudio.delete(key);
    return Promise.resolve(saved);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      savedAppAudio.delete(key);
      resolve(null);
    }, APP_AUDIO_TIMEOUT_MS);
    savedAppAudio.set(key, (dir) => {
      clearTimeout(timer);
      savedAppAudio.delete(key);
      resolve(dir);
    });
  });
}

async function buildClipAppTracks(saved, appAudio, game, firstIndex, volume) {
  const started = Date.now();
  const dumpDir = await appAudio.dir;
  if (!dumpDir) {
    console.warn("ClipX: OBS didn't save the app audio for this clip.");
    return [];
  }

  const outputPath = saved.savedPath.replace(/\.mp4$/i, ".tracks.mp4");
  try {
    const tracks = await buildAppTracks({
      clipPath: saved.savedPath,
      dumpDir,
      clipEndFrame: appAudio.endFrame,
      apps: capturedApps,
      game,
      firstIndex,
      volume,
      outputPath,
    });
    if (tracks.length) {
      await fs.promises.rm(saved.savedPath, { force: true });
      saved.savedPath = outputPath;
      console.info(`ClipX: Added ${tracks.length} app tracks in ${Date.now() - started} ms.`);
    }
    return tracks;
  } catch (error) {
    console.error("ClipX: Failed to add the app tracks:", error);
    await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    return [];
  } finally {
    await fs.promises.rm(dumpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function removeAppAudioDumps() {
  const tempDir = app.getPath("temp");
  const entries = await fs.promises.readdir(tempDir).catch(() => []);
  await Promise.all(entries
    .filter((name) => name.startsWith(APP_AUDIO_DIR_PREFIX))
    .map((name) => fs.promises.rm(path.join(tempDir, name), { recursive: true, force: true }).catch(() => {})));
}

function prepareClipTracks(primaryPath, hasAppTracks) {
  if (hasAppTracks || (getClipGroup(primaryPath)?.files.length ?? 0) > 1) {
    extractClipTracks(primaryPath, { background: true }).catch((error) => console.error("ClipX: Failed to extract the clip's audio tracks:", error));
  }
}

async function finalizeClip(take, savedFiles, options, duplicate, { game, sessionId }, audioTracks = null) {
  const replaysDir = path.join(options.clipsFolder, REPLAYS_DIR_NAME);
  const folderName = await getUniqueDir(replaysDir, getClipName(take.createdAt, game?.name, take.recording ? "Recording" : "Clip"));
  const clipDir = path.join(replaysDir, folderName);
  const screens = take.screens;
  const describeScreen = (screenId) => {
    const match = screens.find((candidate) => candidate.id === screenId);
    return match
      ? { number: match.number, label: match.label, x: match.x, y: match.y, width: match.width, height: match.height, primary: match.primary }
      : null;
  };

  const primary = savedFiles.find(({ recorder }) => recorder.key === "main");
  const secondaries = savedFiles
    .filter(({ recorder }) => recorder.key !== "main")
    .map((saved) => ({ ...saved, screen: describeScreen(saved.recorder.screenId) }))
    .filter((saved) => saved.screen);
  const fixedScreenId = duplicate?.keep === "main" ? duplicate.screenId : null;
  const follows = primary.recorder.plan.screenId === null && fixedScreenId === null;
  const manifest = buildClipManifest({
    folderName,
    createdAt: take.createdAt.toISOString(),
    seconds: take.seconds,
    recording: take.recording,
    game,
    sessionId,
    primary: {
      follows,
      screen: follows ? null : describeScreen(fixedScreenId ?? primary.recorder.screenId),
      audioTracks: audioTracks || getAudioTrackNames({ mic: options.clipMic }),
    },
    secondaries,
  });

  await fs.promises.mkdir(clipDir, { recursive: true });
  await fs.promises.writeFile(path.join(clipDir, CLIP_MANIFEST_NAME), JSON.stringify(manifest, null, 2), "utf-8");

  const sources = [primary, ...secondaries];
  for (const [index, entry] of [...manifest.files.entries()].reverse()) {
    const destination = path.join(clipDir, entry.file);
    await fs.promises.rename(sources[index].savedPath, destination);
    await upsertIndexedClip(options.clipsFolder, destination, { emitChange: entry.role === "primary", isNew: entry.role === "primary" })
      .catch((error) => console.error("ClipX: Failed to index saved clip:", error));
  }

  const copyIndex = duplicate?.keep === "screen" ? secondaries.findIndex((saved) => saved.recorder.screenId === duplicate.screenId) : -1;
  const primaryPath = path.join(clipDir, manifest.files[0].file);
  if (copyIndex !== -1) {
    void keepUploadsDuring(primaryPath, () => moveAudioToScreen(options.clipsFolder, primaryPath, manifest.files[copyIndex + 1].file)).then(() => prepareClipTracks(primaryPath, Boolean(audioTracks)));
  } else {
    prepareClipTracks(primaryPath, Boolean(audioTracks));
  }

  return manifest;
}

async function saveClip() {
  if (latestState.status !== "ready") {
    console.warn("ClipX: Clip hotkey pressed while clipping is", latestState.status, latestState.message || "");
    notify("failed", "Clipping isn't ready", latestState.message || "OBS is still starting.");
    return;
  }
  if (savingClip) {
    return;
  }
  if (activeRecording?.status === "paused") {
    notify("failed", "Can't clip while paused", "Resume the recording to save a clip.");
    return;
  }

  savingClip = writeClip(appliedOptions).finally(() => {
    savingClip = null;
  });
}

async function writeClip(options) {
  const createdAt = new Date();
  const clipStartMs = createdAt.getTime() - (options.clipSeconds + KEYFRAME_PADDING_SECONDS) * 1000;
  const all = [...recorders.values()];
  const duplicate = getDuplicateScreen(recorders.get("main"), all, getScreens(), clipStartMs);
  const skippedScreenId = duplicate?.keep === "main" ? duplicate.screenId : null;
  try {
    const clipGame = options.clipDetectGame ? getGameForClip(options.clipSeconds) : { game: null, sessionId: null };
    const active = all.filter((recorder) => recorder.key === "main" || recorder.screenId !== skippedScreenId);
    const follows = recorders.get("main").plan.screenId === null && skippedScreenId === null;
    const files = active.map((recorder) => ({ role: recorder.key === "main" ? "primary" : "secondary", follows }));
    const notifySaved = () => notify("saved", "Clip saved", describeClip({ game: clipGame.game, seconds: options.clipSeconds, files }));
    if (options.clipAppTracks) {
      await recorderRequest(recorders.get("main"), "CallVendorRequest", { vendorName: OBS_PLUGIN_NAME, requestType: "SnapshotAudio", requestData: {} })
        .catch((error) => console.warn("ClipX: Couldn't snapshot the app audio:", error));
    }
    const endFrame = getAudioFrame();
    const results = await Promise.allSettled(active.map((recorder) => waitForSave(recorder, recorder.key === "main" ? notifySaved : null)));
    const savedFiles = results
      .map((result, index) => (result.status === "fulfilled" ? { recorder: active[index], savedPath: result.value } : null))
      .filter(Boolean);

    if (!savedFiles.some(({ recorder }) => recorder.key === "main")) {
      throw results[active.findIndex((recorder) => recorder.key === "main")].reason;
    }

    const mainSaved = savedFiles.find(({ recorder }) => recorder.key === "main");
    const appAudio = options.clipAppTracks ? { dir: waitForAppAudio(mainSaved.savedPath), endFrame } : null;
    const finishing = finishClip({ createdAt, seconds: options.clipSeconds, recording: false, screens: getScreens() }, savedFiles, results, active, options, duplicate, clipGame, appAudio);
    finishingClips.add(finishing);
    void finishing.finally(() => finishingClips.delete(finishing));
  } catch (error) {
    console.error("ClipX: Failed to save clip:", error);
    notify("failed", "Clip failed", error?.message || "The clip could not be saved.");
    void checkClipsDrive(options.clipsFolder);
  }
}

async function finishClip(take, savedFiles, results, active, options, duplicate, clipGame, appAudio) {
  const { createdAt } = take;
  const noun = take.recording ? "recording" : "clip";
  const pending = appAudio
    ? { id: crypto.randomUUID(), pending: true, createdAt: createdAt.toISOString(), gameName: clipGame.game?.name || null, sessionId: clipGame.sessionId || null, clipsFolder: options.clipsFolder }
    : null;
  if (pending) {
    pendingClips.unshift(pending);
    emitClippingState(latestState);
  }

  try {
    const mainSaved = savedFiles.find(({ recorder }) => recorder.key === "main");
    const keptTracks = getAudioTrackNames({ mic: options.clipMic }).filter((track) => track.kind !== "desktop");
    const appTracks = appAudio ? await buildClipAppTracks(mainSaved, appAudio, clipGame.game, keptTracks.length + 1, options.clipDesktopVolume / 100) : [];
    const manifest = await finalizeClip(take, savedFiles, options, duplicate, clipGame, appTracks.length ? [...keptTracks, ...appTracks] : null);
    console.info(`ClipX: Saved a ${noun} in ${Date.now() - createdAt.getTime()} ms (${describeClip(manifest)}, ${savedFiles.length}/${results.length} files).`);
    const failedCount = results.length - savedFiles.length;
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        console.error(`ClipX: ${active[index].key} failed to save its part of the ${noun}:`, result.reason);
      }
    });

    if (failedCount) {
      notify("failed", take.recording ? "Recording saved, screen missing" : "Clip saved, screen missing", `${describeClip(manifest)} · ${failedCount === 1 ? "1 screen" : `${failedCount} screens`} didn't save`);
    }
  } catch (error) {
    console.error(`ClipX: Failed to save ${noun}:`, error);
    notify("failed", take.recording ? "Recording failed" : "Clip failed", error?.message || `The ${noun} could not be saved.`);
  } finally {
    if (pending) {
      pendingClips.splice(pendingClips.indexOf(pending), 1);
      emitClippingState(latestState);
    }
  }
  void checkClipsDrive(options.clipsFolder);
}

function getWallFrame() {
  return Number((process.hrtime.bigint() * BigInt(APP_SAMPLE_RATE)) / 1000000000n);
}

function getAudioFrame() {
  return getWallFrame() - pausedFrames;
}

function requestRecordingAudio(recorder, requestType) {
  return recorderRequest(recorder, "CallVendorRequest", { vendorName: OBS_PLUGIN_NAME, requestType, requestData: {} })
    .then(({ responseData }) => (responseData?.dir ? responseData : null))
    .catch((error) => {
      console.warn(`ClipX: The OBS plugin's ${requestType} failed:`, error);
      return null;
    });
}

function stopRecorderRecording(recorder) {
  if (recorder.recordedPath) {
    return Promise.resolve(recorder.recordedPath);
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => recorder.recordWaiter?.reject(new Error("OBS took too long to finish the recording.")), RECORD_STOP_TIMEOUT_MS);
    recorder.recordWaiter = {
      resolve: (outputPath) => {
        clearTimeout(timer);
        recorder.recordWaiter = null;
        resolve(outputPath);
      },
      reject: (error) => {
        clearTimeout(timer);
        recorder.recordWaiter = null;
        reject(error);
      },
    };
    recorderRequest(recorder, "StopRecord").catch((error) => recorder.recordWaiter?.reject(error));
  });
}

function releaseRecorders() {
  if (activeRecording) {
    return;
  }
  recordingWanted = false;
  if (!normalizeOptions(storedOptions).enabled) {
    void applyClippingOptions(storedOptions);
  }
}

export async function startRecording() {
  if (activeRecording) {
    return;
  }

  activeRecording = { status: "starting" };
  recordingWanted = true;
  emitClippingState(latestState);
  const started = [];
  let audioDir = null;
  try {
    if (!storedOptions?.clipsFolder) {
      throw new Error("Choose a clips folder in Settings to record.");
    }
    if (latestState.status !== "ready") {
      await applyClippingOptions(storedOptions);
    }
    if (latestState.status !== "ready") {
      throw new Error(latestState.message || "OBS didn't start.");
    }

    const options = appliedOptions;
    const all = [...recorders.values()];
    const main = recorders.get("main");
    audioDir = options.clipAppTracks ? (await requestRecordingAudio(main, "StartRecordingAudio"))?.dir || null : null;
    all.forEach((recorder) => {
      recorder.recordedPath = null;
    });
    const results = await Promise.allSettled(all.map((recorder) => recorderRequest(recorder, "StartRecord")));
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        started.push(all[index]);
      } else {
        console.error(`ClipX: ${all[index].key} failed to start recording:`, result.reason);
      }
    });
    if (!started.includes(main)) {
      throw results[all.indexOf(main)].reason;
    }
    const missing = all.length - started.length;
    if (missing) {
      notify("failed", "Recording without a screen", `${missing === 1 ? "1 screen" : `${missing} screens`} couldn't start recording.`);
    }

    activeRecording = { status: "on", startedAt: Date.now(), screens: getScreens(), options, recorders: started, audioDir, pausedFrom: null, pausedFrames: 0, resuming: null };
    console.info(`ClipX: Started recording (${started.length}/${all.length} screens).`);
  } catch (error) {
    console.error("ClipX: Failed to start recording:", error);
    for (const recorder of started) {
      recorderRequest(recorder, "StopRecord").catch(() => {});
    }
    if (audioDir) {
      void requestRecordingAudio(recorders.get("main"), "StopRecordingAudio")
        .finally(() => fs.promises.rm(audioDir, { recursive: true, force: true }).catch(() => {}));
    }
    activeRecording = null;
    releaseRecorders();
    notify("failed", "Recording failed", error?.message || "The recording couldn't start.");
  }
  emitClippingState(latestState);
}

export function stopRecording() {
  const current = activeRecording;
  if (current?.status === "on" || current?.status === "paused") {
    current.stopping = endRecording(current);
  }
  return current?.stopping || Promise.resolve();
}

function isRecording() {
  return ["on", "paused", "stopping"].includes(activeRecording?.status);
}

export function isSaving() {
  return isRecording() || Boolean(savingClip) || finishingClips.size > 0;
}

export async function finishSaving() {
  await stopRecording();
  while (savingClip || finishingClips.size) {
    await savingClip?.catch(() => {});
    await Promise.allSettled([...finishingClips]);
  }
}

async function sendToRecorders(recordersToSend, requestType) {
  const results = await Promise.allSettled(recordersToSend.map((recorder) => recorderRequest(recorder, requestType)));
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      console.error(`ClipX: ${recordersToSend[index].key} failed to ${requestType}:`, result.reason);
    }
  });
  return results;
}

async function resumeRecorders(current) {
  const frames = getWallFrame() - current.pausedFrom;
  const results = await sendToRecorders(current.recorders, "ResumeRecord");
  pausedFrames += frames;
  current.pausedFrames += frames;
  current.pausedFrom = null;
  return results.every((result) => result.status === "fulfilled");
}

export async function pauseRecording() {
  const current = activeRecording;
  if (current?.status !== "on") {
    return;
  }

  current.status = "paused";
  current.pausedFrom = getWallFrame();
  emitClippingState(latestState);
  const results = await sendToRecorders(current.recorders, "PauseRecord");
  if (results.some((result) => result.status === "rejected") && current.status === "paused") {
    await sendToRecorders(current.recorders.filter((_recorder, index) => results[index].status === "fulfilled"), "ResumeRecord");
    current.status = "on";
    current.pausedFrom = null;
    emitClippingState(latestState);
    notify("failed", "Couldn't pause the recording", "It's still recording.");
  }
}

export async function resumeRecording() {
  const current = activeRecording;
  if (current?.status !== "paused" || current.resuming) {
    return;
  }

  current.resuming = resumeRecorders(current);
  const resumed = await current.resuming;
  current.resuming = null;
  if (current.status !== "paused") {
    return;
  }
  current.status = "on";
  emitClippingState(latestState);
  if (!resumed) {
    notify("failed", "A screen didn't resume", "The recording was stopped and saved so its screens stay in step.");
    void stopRecording();
  }
}

async function endRecording(current) {
  const wasPaused = current.status === "paused";
  current.status = "stopping";
  emitClippingState(latestState);
  if (current.resuming) {
    await current.resuming;
  } else if (wasPaused) {
    await resumeRecorders(current);
  }

  const { startedAt } = current;
  const options = { ...current.options, clipDesktopVolume: appliedOptions.clipDesktopVolume };
  const createdAt = new Date();
  const wallSeconds = (createdAt.getTime() - startedAt) / 1000;
  const seconds = Math.max(1, Math.round(wallSeconds - current.pausedFrames / APP_SAMPLE_RATE));
  const main = current.recorders.find((recorder) => recorder.key === "main");
  const duplicate = getDuplicateScreen(main, current.recorders, current.screens, startedAt);
  const skippedScreenId = duplicate?.keep === "main" ? duplicate.screenId : null;
  const isSkipped = (recorder) => recorder.key !== "main" && recorder.screenId === skippedScreenId;
  const clipGame = options.clipDetectGame ? getGameForClip(wallSeconds) : { game: null, sessionId: null };
  const endFrame = getAudioFrame();
  const allResults = await Promise.allSettled(current.recorders.map(stopRecorderRecording));
  const audio = current.audioDir ? await requestRecordingAudio(main, "StopRecordingAudio") : null;
  const audioDir = audio?.dir || null;
  if (audio?.failed) {
    notify("failed", "Some app audio wasn't saved", "ClipX couldn't write it to the temp folder, which may be full. The recording itself is saved.");
  }
  activeRecording = null;
  emitClippingState(latestState);

  const active = current.recorders.filter((recorder) => !isSkipped(recorder));
  const results = allResults.filter((result, index) => {
    if (isSkipped(current.recorders[index]) && result.status === "fulfilled") {
      void fs.promises.rm(result.value, { force: true }).catch(() => {});
    }
    return !isSkipped(current.recorders[index]);
  });
  const savedFiles = results
    .map((result, index) => (result.status === "fulfilled" ? { recorder: active[index], savedPath: result.value } : null))
    .filter(Boolean);

  const mainResult = results[active.indexOf(main)];
  if (mainResult.status === "rejected") {
    console.error("ClipX: Failed to save the recording:", mainResult.reason);
    notify("failed", "Recording failed", mainResult.reason?.message || "The recording could not be saved.");
    if (audioDir) {
      await fs.promises.rm(audioDir, { recursive: true, force: true }).catch(() => {});
    }
    releaseRecorders();
    return;
  }

  const follows = main.plan.screenId === null && skippedScreenId === null;
  const files = active.map((recorder) => ({ role: recorder.key === "main" ? "primary" : "secondary", follows }));
  notify("saved", "Recording saved", describeClip({ recording: true, game: clipGame.game, seconds, files }));
  const appAudio = audioDir ? { dir: audioDir, endFrame } : null;
  const finishing = finishClip({ createdAt, seconds, recording: true, screens: current.screens }, savedFiles, results, active, options, duplicate, clipGame, appAudio);
  finishingClips.add(finishing);
  await finishing.finally(() => finishingClips.delete(finishing));
  releaseRecorders();
}

function stopHotkey() {
  clearInterval(hotkeyTimer);
  hotkeyTimer = null;
}

function registerHotkey(accelerator) {
  stopHotkey();
  const hotkey = parseAccelerator(accelerator);
  hotkeyError = hotkey ? null : `${accelerator} isn't a valid hotkey.`;

  if (hotkey) {
    let wasDown = false;
    hotkeyTimer = setInterval(() => {
      const down = isHotkeyDown(hotkey, isKeyDown);
      if (down && !wasDown) {
        void saveClip();
      }
      wasDown = down;
    }, HOTKEY_POLL_MS);
  }

  emitClippingState(latestState);
}

async function onGameChange() {
  emitClippingState(latestState);
}

function syncGameDetection(options) {
  if (options.enabled && options.clipDetectGame) {
    startGameDetection({ onChange: () => void onGameChange() });
  } else {
    stopGameDetection();
  }
}

function watchDisplays() {
  if (watchingDisplays) {
    return;
  }
  watchingDisplays = true;

  const restartForNewScreens = async () => {
    emitClippingState(latestState);
    await stopRecording();
    await savingClip;
    if (recorders.size && appliedOptions?.enabled && requestedOptions === appliedOptions) {
      stopObs();
      queueApply(appliedOptions);
    }
  };
  screen.on("display-added", restartForNewScreens);
  screen.on("display-removed", restartForNewScreens);
  screen.on("display-metrics-changed", async () => {
    emitClippingState(latestState);
    for (const recorder of recorders.values()) {
      await refreshMonitorItems(recorder)
        .then(() => pointRecorderAt(recorder, recorder.screenId))
        .catch((error) => console.error("ClipX: Failed to refresh screens:", error));
    }
  });
}

function normalizeOptions(options) {
  const hasFolder = Boolean(options?.clipsFolder);
  const clipping = options?.clippingEnabled === true && hasFolder;
  return {
    ...getRecordingOptions(options),
    clipping,
    enabled: (clipping || recordingWanted) && hasFolder,
    clipsFolder: options?.clipsFolder || "",
  };
}

function getLaunchKey(options) {
  return JSON.stringify([
    options.clipsFolder,
    options.clipSeconds,
    options.clipAutoSwitch,
    options.clipAutoSwitch ? null : String(options.clipPrimaryScreen),
    options.clipDisabledScreens.map(String).sort(),
    options.clipPrimaryHeight,
    options.clipPrimaryFps,
    options.clipPrimaryBitrate,
    options.clipSecondaryHeight,
    options.clipSecondaryFps,
    options.clipSecondaryBitrate,
    options.clipMic,
    options.clipAppTracks,
  ]);
}

async function applyOptions(next) {
  const previous = appliedOptions;
  appliedOptions = next;

  if (!next.clipping) {
    stopHotkey();
    hotkeyError = null;
  } else if (!previous?.clipping || next.clipHotkey !== previous.clipHotkey) {
    registerHotkey(next.clipHotkey);
  }
  syncGameDetection(next);

  if (!recorders.size || getLaunchKey(next) !== getLaunchKey(previous)) {
    await finishSaving();
    if (appliedOptions !== next) {
      return;
    }

    stopObs();
    const controller = new AbortController();
    startupController = controller;

    try {
      await ensureObsInstalled(controller.signal);
      await installObsPlugin(getInstallRoot()).catch((error) => console.error("ClipX: Failed to install the OBS plugin:", error));
      await launchRecorders(next, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      throw error;
    }
  } else {
    await setVolumes(recorders.get("main"), next).catch((error) => console.error("ClipX: Failed to set the recording volumes:", error));
    syncAudio();
  }
}

function queueApply(next) {
  requestedOptions = next;
  applyQueue = applyQueue
    .then(() => {
      if (requestedOptions === next) {
        return applyOptions(next);
      }
    })
    .catch((error) => {
      stopObs();
      if (requestedOptions !== next) {
        return;
      }

      console.error("ClipX: Failed to apply clipping options:", error);
      emitClippingState({ status: "error", message: error?.message || "Clipping failed to start." });
    });
  return applyQueue;
}

export function getClippingState() {
  return getSnapshot();
}

export function applyClippingOptions(options) {
  storedOptions = options || {};
  watchDisplays();
  const next = normalizeOptions(options);
  if (next.enabled) {
    return queueApply(next);
  }

  requestedOptions = next;
  if (appliedOptions?.enabled) {
    stopClipping();
  }
  appliedOptions = next;
  return applyQueue;
}

export function stopClipping() {
  stopHotkey();
  hotkeyError = null;
  stopGameDetection();
  stopObs();
  emitClippingState({ status: "off" });
}

export async function getAppIcon(exe) {
  const exeName = path.basename(exe);
  if (!exeName) {
    return null;
  }

  const iconPath = path.join(app.getPath("userData"), "app-icons", `${exeName.toLowerCase()}.png`);
  const cached = await fs.promises.readFile(iconPath).catch(() => null);
  if (cached) {
    return `data:image/png;base64,${cached.toString("base64")}`;
  }

  const exePath = findProcessPath(exeName);
  if (!exePath || !path.isAbsolute(exePath)) {
    return null;
  }

  const icon = await app.getFileIcon(exePath, { size: "normal" });
  if (icon.isEmpty()) {
    return null;
  }
  await fs.promises.mkdir(path.dirname(iconPath), { recursive: true });
  await fs.promises.writeFile(iconPath, icon.toPNG());
  return icon.toDataURL();
}

export async function setDetectedGame(game) {
  await setGameForCurrentExe(game);
  return getSnapshot();
}

export function previewToast() {
  const seconds = (requestedOptions || getRecordingOptions({})).clipSeconds;
  notify("saved", "Clip saved", [getCurrentGame()?.name || "Preview", `last ${seconds} s`].join(" · "));
}

export function identifyScreens() {
  const screens = getScreens();
  for (const display of screen.getAllDisplays()) {
    const number = screens.find((candidate) => candidate.id === display.id)?.number;
    const win = new BrowserWindow({
      ...display.bounds,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      show: false,
    });
    win.setIgnoreMouseEvents(true);
    win.once("ready-to-show", () => win.showInactive());
    void win.loadURL(`data:text/html,${encodeURIComponent(
      `<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:transparent;font:600 240px 'Segoe UI',sans-serif;color:#fff;text-shadow:0 0 32px rgba(0,0,0,.85)">${number}</body>`,
    )}`);
    setTimeout(() => {
      if (!win.isDestroyed()) {
        win.destroy();
      }
    }, IDENTIFY_DURATION_MS);
  }
}

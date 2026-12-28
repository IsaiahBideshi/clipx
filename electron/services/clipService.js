import fs from "fs";
import path from "path";
import { createHash } from "node:crypto";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import { app } from "electron";
import { rename } from "fs/promises";

import { getMediaInfo, resolveFfmpegPath } from "../utils/ffmpeg.js";
import { renameWithRetry } from "../utils/videoFiles.js";
import { STREAM_COPY_BITRATE, renderStreamCopy } from "../utils/streamCopy.js";
import { uploadClipFiles, deleteClipBlobs } from "../utils/clipUpload.js";
import { getIndexedClipData, setIndexedClipMetadata, markIndexedClipMissing, getWatchedRootForPath, upsertIndexedClip, getCachedThumbnailPath, getClipGroup, forgetClip, moveClipReferences, getClipDraft, saveClipDraft, isIndexedClipNew, getLegacyClipDataPath } from "./clipIndexService.js";
import { CLIP_MANIFEST_NAME, getManifestFile, keepManifestFile, removeManifestFile, renameManifestFile } from "../utils/clipManifest.js";
import { renderClip, killOnAbort, lowerPriority } from "../utils/clipRender.js";
import { areEffectsValid } from "../utils/clipEffects.js";
import { areLayersValid, areValidSections } from "../utils/clipSections.js";
import { areSoundsValid } from "../utils/clipSounds.js";
import { copyScreenAudio } from "../utils/screenAudio.js";
import { checkClipSounds } from "./clipSoundService.js";
import { getSupabaseAccessToken } from "../ipc/authStorage.js";

ffmpeg.setFfmpegPath(resolveFfmpegPath(ffmpegPath));

export class ClipServiceError extends Error {
  constructor(message, statusCode = 500) {
    super(message);
    this.name = "ClipServiceError";
    this.statusCode = statusCode;
  }
}

const uploadApi = {
  base: (process.env.VITE_DATABASE_URL || "https://clipx.bideshi.tech").replace(/\/+$/, ""),
  getToken: getSupabaseAccessToken,
};

function stripVideoExtension(fileName) {
  return String(fileName || "").replace(/\.(mp4|webm|mov)$/i, "");
}

function buildClipOutputName(baseName) {
  const safeName = String(baseName || "Untitled Clip")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
    .trim();
  return `${safeName || "Untitled Clip"}.mp4`;
}

function buildThumbnailOutputName(baseName) {
  return buildClipOutputName(baseName).replace(/\.mp4$/, ".jpg");
}

function getScreenSource(clipPath, screen) {
  if (!screen) {
    return null;
  }

  const file = getClipGroup(clipPath)?.files.find((entry) => entry.path === screen.path && entry.role === "secondary");
  if (!file) {
    throw new ClipServiceError("That screen is no longer part of this clip.", 404);
  }

  const shift = Number(screen.shift);
  return { videoPath: file.path, audioPath: clipPath, shift: Number.isFinite(shift) ? shift : 0 };
}

function resolveSources(clipPath, sections) {
  return sections.map((section) => {
    const sourcePath = section.clip?.path ?? clipPath;
    if (section.clip && !fs.existsSync(sourcePath)) {
      throw new ClipServiceError(`Can't find "${stripVideoExtension(path.basename(sourcePath))}". It was probably moved or deleted. Delete its part from the timeline and try again.`, 404);
    }
    const source = getScreenSource(sourcePath, section.screen);
    return { ...section, screen: source && { path: source.videoPath, shift: source.shift } };
  });
}

async function renderClipThumbnail(videoPath, duration, outputPath, signal = null) {
  await new Promise((resolve, reject) => {
    killOnAbort(ffmpeg(videoPath), signal)
      .screenshots({
        timestamps: [duration >= 1 ? "1" : "0"],
        filename: path.basename(outputPath),
        folder: path.dirname(outputPath),
        size: "320x180",
      })
      .on("end", resolve)
      .on("error", reject);
  });
}

async function renderUpscaledClipSegment4K(videoPath, startTime, endTime, outputPath) {
  await new Promise((resolve, reject) => {
    ffmpeg(videoPath)
      .setStartTime(startTime)
      .setDuration(endTime - startTime)
      .videoFilters("scale=3840:2160:force_original_aspect_ratio=decrease:flags=lanczos,pad=3840:2160:(ow-iw)/2:(oh-ih)/2")
      .outputOptions([
        "-c:v libx264",
        "-preset slow",
        "-profile:v high",
        "-level:v 5.1",
        "-crf 14",
        "-b:v 45M",
        "-maxrate 68M",
        "-bufsize 136M",
        "-pix_fmt yuv420p",
        "-movflags +faststart",
        "-c:a aac",
        "-b:a 320k",
      ])
      .output(outputPath)
      .on("end", resolve)
      .on("error", reject)
      .run();
  });
}

async function getClipDataFromDir(clipDir) {
  const clipDataPath = getLegacyClipDataPath();
  try {
    const raw = await fs.promises.readFile(clipDataPath, "utf-8");
    if (!raw.trim()) {
      return { clips: [] };
    }

    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.clips)) {
      return parsed;
    }
    if (Array.isArray(parsed)) {
      return { clips: parsed };
    }

    return { clips: [] };
  } catch (error) {
    if (error && error.code === "ENOENT") {
      await fs.promises.mkdir(clipDir, { recursive: true });
      const initialData = { clips: [] };
      await fs.promises.writeFile(clipDataPath, JSON.stringify(initialData, null, 2), "utf-8");
      return initialData;
    }

    console.error("ClipX: Failed to read clipsData.json:", error);
    return { clips: [] };
  }
}

async function saveClipData(clipDir, clipEntry) {
  const clipDataPath = getLegacyClipDataPath();
  const clipsData = await getClipDataFromDir(clipDir);

  if (!Array.isArray(clipsData.clips)) {
    clipsData.clips = [];
  }

  const index = clipsData.clips.findIndex((item) => item.path === clipEntry.path);
  if (index >= 0) {
    clipsData.clips[index] = {
      ...clipsData.clips[index],
      ...clipEntry,
      updatedAt: Date.now(),
    };
  } else {
    clipsData.clips.push({
      ...clipEntry,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }

  await fs.promises.writeFile(clipDataPath, JSON.stringify(clipsData, null, 2), "utf-8");
  setIndexedClipMetadata(clipEntry.path, clipEntry);
}

const savingPaths = new Set();

export async function saveClip(options, onProgress = () => {}, signal = null) {
  const clip = options.clip;
  const videoPath = clip.path;
  const clipTitle = options.title || `Untitled Clip ${Date.now()}`;
  const tags = options.tags || [];
  let game = options.game || null;
  if (options.game && typeof options.game === "object") {
    game.image = game.image?.replace("t_thumb", "t_cover_big") || null;
  }

  if (!videoPath || typeof videoPath !== "string") {
    throw new TypeError("save-clip: videoPath must be a non-empty string");
  }
  if (!areValidSections(options.sections)) {
    throw new TypeError("save-clip: Invalid sections");
  }
  const layers = options.layers ?? [];
  if (!areLayersValid(layers)) {
    throw new TypeError("save-clip: Invalid layers");
  }
  const effects = options.effects ?? [];
  if (!areEffectsValid(effects)) {
    throw new TypeError("save-clip: Invalid effects");
  }
  const sounds = options.sounds ?? [];
  if (!areSoundsValid(sounds)) {
    throw new TypeError("save-clip: Invalid sounds");
  }
  await checkClipSounds(sounds);

  const sections = resolveSources(videoPath, options.sections);
  const sourceDir = path.dirname(videoPath);
  const outputDir = path.join(sourceDir, "ClipX Videos");
  await fs.promises.mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, buildClipOutputName(clipTitle));

  const fileExists = await fs.promises.access(outputPath, fs.constants.F_OK)
    .then(() => true)
    .catch(() => false);

  if (fileExists || savingPaths.has(outputPath)) {
    throw new Error(`A clip named "${clipTitle}" already exists`);
  }

  const partPath = `${outputPath}.part`;
  let duration = 0;
  savingPaths.add(outputPath);
  try {
    duration = await renderClip(videoPath, sections, partPath, { getInfo: getMediaInfo, mix: options.mix, vertical: options.vertical === true, layers, effects, sounds, signal, onProgress });
    signal?.throwIfAborted();
    await renameWithRetry(partPath, outputPath);
  } catch (error) {
    await fs.promises.rm(partPath, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 })
      .catch((cleanupError) => console.error("ClipX: Failed to delete an unfinished save:", cleanupError));
    throw error;
  } finally {
    savingPaths.delete(outputPath);
  }

  const stat = await fs.promises.stat(outputPath);
  if (!stat.size) {
    throw new Error("Output file is empty");
  }

  await saveClipData(outputDir, {
    path: outputPath,
    name: path.basename(outputPath),
    sourcePath: sections[0].screen?.path || sections[0].clip?.path || videoPath,
    originalPath: videoPath,
    merged: sections.some((section) => section.clip),
    size: stat.size,
    modifiedAt: stat.mtimeMs,
    startTime: Math.min(...sections.map((section) => section.start)),
    endTime: Math.max(...sections.map((section) => section.end)),
    duration,
    tags,
    game: game ? game : null,
  });

  const root = getWatchedRootForPath(outputPath) || sourceDir;
  await upsertIndexedClip(root, outputPath, { emitChange: true });

  return { status: 200, path: outputPath, duration };
}

export async function uploadClip(app, options, onProgress = () => {}, signal = null) {
  const clip = options?.clip;
  const videoPath = clip?.path;
  const clipTitle = options?.title || stripVideoExtension(clip?.name) || `Untitled Clip ${Date.now()}`;
  const tags = options?.tags || [];
  const game = options?.game || null;
  const userId = options?.userId || null;

  if (!videoPath || typeof videoPath !== "string") {
    throw new TypeError("upload-clip: videoPath must be a non-empty string");
  }
  if (!areValidSections(options.sections)) {
    throw new TypeError("upload-clip: Invalid sections");
  }
  const layers = options.layers ?? [];
  if (!areLayersValid(layers)) {
    throw new TypeError("upload-clip: Invalid layers");
  }
  const effects = options.effects ?? [];
  if (!areEffectsValid(effects)) {
    throw new TypeError("upload-clip: Invalid effects");
  }
  const sounds = options.sounds ?? [];
  if (!areSoundsValid(sounds)) {
    throw new TypeError("upload-clip: Invalid sounds");
  }
  await checkClipSounds(sounds);

  const tempDir = path.join(app.getPath("temp"), "clipx", "uploads");
  await fs.promises.mkdir(tempDir, { recursive: true });
  const tempStamp = Date.now();
  const tempPath = path.join(tempDir, `${tempStamp}-${buildClipOutputName(clipTitle)}`);
  const tempThumbPath = path.join(tempDir, `${tempStamp}-${buildThumbnailOutputName(clipTitle)}`);
  const tempStreamPath = path.join(tempDir, `${tempStamp}-stream-${buildClipOutputName(clipTitle)}`);

  const renders = [];
  try {
    const startedAt = Date.now();
    const sections = resolveSources(videoPath, options.sections);
    let encoded = false;
    const duration = await renderClip(videoPath, sections, tempPath, {
      getInfo: getMediaInfo,
      mix: options.mix,
      vertical: options.vertical === true,
      layers,
      effects,
      sounds,
      signal,
      onProgress: (percent) => {
        encoded = true;
        onProgress(percent, true);
      },
    });
    if (encoded) {
      onProgress(0);
    }

    const { size } = await fs.promises.stat(tempPath);
    const needsStreamCopy = (size * 8) / duration > STREAM_COPY_BITRATE * 1.25;
    const totalBytes = size + (needsStreamCopy ? (STREAM_COPY_BITRATE * duration) / 8 : 0);
    let lastPercent = 0;
    const streamRender = needsStreamCopy
      ? renderStreamCopy(tempPath, tempStreamPath, signal).then(() => tempStreamPath, (streamError) => {
        console.error("ClipX: Failed to render stream copy:", streamError);
        return null;
      })
      : Promise.resolve(null);
    const thumbnailRender = renderClipThumbnail(tempPath, duration, tempThumbPath, signal)
      .then(() => tempThumbPath, (thumbnailError) => {
        console.error("ClipX: Failed to render thumbnail:", thumbnailError);
        return null;
      });
    renders.push(streamRender, thumbnailRender);

    const result = await uploadClipFiles(uploadApi, {
      videoPath: tempPath,
      streamRender,
      thumbnailRender,
      videoName: buildClipOutputName(clipTitle),
      thumbnailName: buildThumbnailOutputName(clipTitle),
      userId,
      onProgress: (uploadedBytes) => {
        const percent = Math.min(99, Math.floor((uploadedBytes / totalBytes) * 100));
        if (percent > lastPercent) {
          lastPercent = percent;
          onProgress(percent);
        }
      },
      signal,
    });
    console.info(`ClipX: Uploaded a clip in ${Date.now() - startedAt} ms (${Math.round(size / 1e6)} MB).`);
    return { status: 200, ...result };

  } finally {
    void Promise.all(renders).then(async () => {
      for (const filePath of [tempPath, tempThumbPath, tempStreamPath]) {
        try {
          await fs.promises.unlink(filePath);
        } catch (_error) {
        }
      }
    });
  }
}

export async function deleteClipBlob(blobs) {
  await deleteClipBlobs(uploadApi, blobs);
}

const TRACK_CACHE_BYTES = 500 * 1024 * 1024;

let tracksJob = Promise.resolve();
let runningTracks = null;
let openClipPath = null;

function queueTracksJob(clipPath, job) {
  const result = tracksJob.then(() => {
    const running = { clipPath, done: job() };
    runningTracks = running;
    return running.done.finally(() => {
      if (runningTracks === running) {
        runningTracks = null;
      }
    });
  });
  tracksJob = result.catch(() => {});
  return result;
}

async function waitForTracksJob(clipPath) {
  if (runningTracks && path.resolve(runningTracks.clipPath).toLowerCase() === path.resolve(clipPath).toLowerCase()) {
    await runningTracks.done.catch(() => {});
  }
}

function getTracksDir() {
  return path.join(app.getPath("temp"), "clipx", "tracks");
}

async function getTracksOutputDir(clipPath) {
  const stat = await fs.promises.stat(clipPath);
  const key = createHash("sha1").update(`${clipPath}|${stat.size}|${stat.mtimeMs}`).digest("hex").slice(0, 16);
  return path.join(getTracksDir(), key);
}

async function findTracks(clipPath) {
  const group = getClipGroup(clipPath);
  const tracks = getManifestFile(group?.manifest, path.basename(clipPath))?.audioTracks || [];
  if (!tracks.length) {
    return { tracks, outputDir: null, outputs: [], cached: true };
  }

  const outputDir = await getTracksOutputDir(clipPath);
  const outputs = tracks.map((track) => ({ index: track.index, path: path.join(outputDir, `${track.index}.m4a`) }));
  const cached = outputs.every((output) => fs.existsSync(output.path));
  if (cached) {
    const now = new Date();
    await fs.promises.utimes(outputDir, now, now).catch(() => {});
  }
  return { tracks, outputDir, outputs, cached };
}

export async function getCachedClipTracks(clipPath) {
  if (typeof clipPath !== "string" || clipPath.length === 0) {
    throw new TypeError("get-cached-clip-tracks: clipPath must be a non-empty string");
  }

  openClipPath = clipPath;
  const { outputs, cached } = await findTracks(clipPath);
  return cached ? outputs : null;
}

export async function extractClipTracks(clipPath, { background = false } = {}) {
  if (typeof clipPath !== "string" || clipPath.length === 0) {
    throw new TypeError("extract-clip-tracks: clipPath must be a non-empty string");
  }

  if (!background) {
    openClipPath = clipPath;
  }
  return queueTracksJob(clipPath, () => extractTracks(clipPath, background));
}

async function extractTracks(clipPath, background) {
  const { tracks, outputDir, outputs, cached } = await findTracks(clipPath);
  if (cached) {
    return outputs;
  }

  const partDir = `${outputDir}.part`;
  await fs.promises.rm(partDir, { recursive: true, force: true });
  await fs.promises.mkdir(partDir, { recursive: true });
  try {
    await new Promise((resolve, reject) => {
      const command = ffmpeg(clipPath);
      for (const track of tracks) {
        command.output(path.join(partDir, `${track.index}.m4a`)).outputOptions(["-map", `0:a:${track.index - 1}`, "-c", "copy"]);
      }
      if (background) {
        lowerPriority(command);
      }
      command.on("end", resolve).on("error", reject).run();
    });
    await fs.promises.rm(outputDir, { recursive: true, force: true });
    await renameWithRetry(partDir, outputDir);
  } catch (error) {
    await fs.promises.rm(partDir, { recursive: true, force: true });
    throw error;
  }

  await pruneTracksCache(path.dirname(outputDir)).catch((error) => console.error("ClipX: Failed to prune the audio track cache:", error));
  return outputs;
}

async function getDirSize(dirPath) {
  const names = await fs.promises.readdir(dirPath);
  const stats = await Promise.all(names.map((name) => fs.promises.stat(path.join(dirPath, name))));
  return stats.reduce((total, stat) => total + stat.size, 0);
}

async function pruneTracksCache(tracksDir) {
  const entries = await fs.promises.readdir(tracksDir, { withFileTypes: true });
  const dirs = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const dirPath = path.join(tracksDir, entry.name);
        const stat = await fs.promises.stat(dirPath);
        return { dirPath, mtimeMs: stat.mtimeMs, size: await getDirSize(dirPath), partial: entry.name.endsWith(".part") };
      })
  );
  const openDir = openClipPath ? await getTracksOutputDir(openClipPath).catch(() => null) : null;
  const complete = dirs.filter((dir) => !dir.partial).sort((a, b) => b.mtimeMs - a.mtimeMs);
  let total = 0;
  const stale = complete.filter((dir, index) => {
    total += dir.size;
    return index > 0 && total > TRACK_CACHE_BYTES && dir.dirPath !== openDir;
  });
  for (const { dirPath } of [...dirs.filter((dir) => dir.partial), ...stale]) {
    await fs.promises.rm(dirPath, { recursive: true, force: true });
  }
}

async function updateClipManifest(clipDir, update) {
  const manifestPath = path.join(clipDir, CLIP_MANIFEST_NAME);
  let manifest;
  try {
    manifest = JSON.parse(await fs.promises.readFile(manifestPath, "utf-8"));
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.error("ClipX: Failed to read clip manifest:", error);
    }
    return;
  }

  const updated = update(manifest);
  if (updated) {
    await fs.promises.writeFile(manifestPath, JSON.stringify(updated, null, 2), "utf-8");
  }
}

export async function renameClip(clipPath, newName) {
  if (typeof clipPath !== "string" || clipPath.length === 0) {
    throw new TypeError("rename-clip: clipPath must be a non-empty string");
  }
  if (typeof newName !== "string" || newName.trim().length === 0) {
    throw new TypeError("rename-clip: newName must be a non-empty string");
  }

  const ext = path.extname(clipPath);
  if (!ext) {
    throw new Error("rename-clip: clipPath must have a valid file extension");
  }

  const trimmedName = newName.trim();
  const baseName = trimmedName.toLowerCase().endsWith(ext.toLowerCase())
    ? trimmedName.slice(0, -ext.length).trim()
    : trimmedName;

  if (
    !baseName ||
    baseName === "." ||
    baseName === ".." ||
    /[<>:"/\\|?*\x00-\x1F]/.test(baseName) ||
    /[. ]$/.test(baseName) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(baseName)
  ) {
    throw new Error("rename-clip: newName contains invalid filename characters");
  }

  const clipDir = path.dirname(clipPath);
  const newClipPath = path.join(clipDir, baseName + ext);

  if (newClipPath !== clipPath && fs.existsSync(newClipPath)) {
    throw new ClipServiceError(`A clip named "${baseName + ext}" already exists`, 409);
  }

  const thumbPath = getCachedThumbnailPath(clipPath) || getThumbnailPath(clipPath);
  const savedData = getIndexedClipData(clipPath);
  const isNew = isIndexedClipNew(clipPath);

  try {
    await waitForTracksJob(clipPath);
    await rename(clipPath, newClipPath);
    await rename(thumbPath, getThumbnailPath(newClipPath)).catch((error) => {
      if (error.code !== "ENOENT") {
        console.error(`Failed to rename thumbnail at ${thumbPath}:`, error);
      }
    });
    await updateClipManifest(clipDir, (manifest) => renameManifestFile(manifest, path.basename(clipPath), path.basename(newClipPath)))
      .catch((error) => console.error("ClipX: Failed to update clip manifest after rename:", error));

    const root = getWatchedRootForPath(newClipPath) || clipDir;
    moveClipReferences(clipPath, newClipPath);
    await upsertIndexedClip(root, newClipPath, {
      emitChange: true,
      isNew,
      savedMetadata: savedData ? { ...savedData, path: newClipPath, name: path.basename(newClipPath) } : null,
    });
    if (newClipPath !== clipPath) {
      markIndexedClipMissing(clipPath, { emitChange: true });
    }

    return { path: newClipPath, name: path.basename(newClipPath) };
  } catch (error) {
    console.error(`Failed to rename clip from ${clipPath} to ${newClipPath}:`, error);
    throw new ClipServiceError(`Failed to rename clip: ${error.message}`, 500);
  }
}

async function removeClipManifest(dirPath) {
  await fs.promises.rm(path.join(dirPath, CLIP_MANIFEST_NAME), { force: true });
  await fs.promises.rmdir(dirPath).catch(() => {});
}

export async function deleteClip(clipPath) {
  if (typeof clipPath !== "string" || clipPath.length === 0) {
    throw new TypeError("delete-clip: clipPath must be a non-empty string");
  }

  const group = getClipGroup(clipPath);
  const entry = getManifestFile(group?.manifest, path.basename(clipPath));
  if (entry?.role === "primary" && group.files.length > 1) {
    throw new Error("Failed to delete clip: the other screens use this file's audio, so delete all screens instead.");
  }

  await deleteClipFile(clipPath);
  forgetClip(clipPath);
  if (entry?.role === "secondary") {
    await updateClipManifest(group.path, (manifest) => removeManifestFile(manifest, entry.file));
  } else if (entry) {
    await removeClipManifest(group.path);
  }
}

export async function deleteClipGroup(clipPath) {
  if (typeof clipPath !== "string" || clipPath.length === 0) {
    throw new TypeError("delete-clip-group: clipPath must be a non-empty string");
  }

  const group = getClipGroup(clipPath);
  if (!group) {
    return deleteClip(clipPath);
  }

  for (const file of group.files) {
    await deleteClipFile(file.path);
  }
  forgetClip(clipPath);
  await removeClipManifest(group.path);
}

export async function keepClipScreen(clipPath, screen) {
  if (typeof clipPath !== "string" || clipPath.length === 0) {
    throw new TypeError("keep-clip-screen: clipPath must be a non-empty string");
  }

  const group = getClipGroup(clipPath);
  const primary = group?.files.find((file) => file.path === clipPath && file.role === "primary");
  if (!primary) {
    throw new ClipServiceError("This clip has no other screens.", 404);
  }

  const source = getScreenSource(clipPath, screen);
  let keptPath = primary.path;
  let keptFile = primary.file;
  if (source) {
    keptFile = group.files.find((file) => file.path === source.videoPath).file;
    keptPath = path.join(group.path, `${stripVideoExtension(primary.file)} (${stripVideoExtension(keptFile)}).mp4`);
    if (fs.existsSync(keptPath)) {
      throw new ClipServiceError(`A clip named "${path.basename(keptPath)}" already exists`, 409);
    }

    try {
      await copyScreenAudio(source.videoPath, primary.path, keptPath);
    } catch (error) {
      await fs.promises.rm(keptPath, { force: true });
      throw error;
    }
  }

  const keptName = path.basename(keptPath);
  const others = group.files.filter((file) => file.path !== keptPath);
  try {
    const manifest = keepManifestFile(group.manifest, keptFile, keptName, others.map((file) => file.file));
    await fs.promises.writeFile(path.join(group.path, CLIP_MANIFEST_NAME), JSON.stringify(manifest, null, 2), "utf-8");
  } catch (error) {
    if (source) {
      await fs.promises.rm(keptPath, { force: true });
    }
    throw error;
  }

  const left = [];
  for (const file of others) {
    await deleteClipFile(file.path).catch(() => left.push(file));
  }
  await updateClipManifest(group.path, (manifest) => keepManifestFile(manifest, keptName, keptName, left.map((file) => file.file)))
    .catch((error) => console.error("ClipX: Failed to update clip manifest after keeping a screen:", error));

  const root = getWatchedRootForPath(keptPath) || group.path;
  if (source) {
    const draft = getClipDraft(primary.path);
    saveClipDraft(primary.path, draft && { version: draft.version, details: draft.details });
  }
  moveClipReferences(primary.path, keptPath);
  for (const file of left) {
    await upsertIndexedClip(root, file.path, { emitChange: true })
      .catch((error) => console.error("ClipX: Failed to index a screen that couldn't be deleted:", error));
  }
  return upsertIndexedClip(root, keptPath, { emitChange: true });
}

function getThumbnailPath(clipPath) {
  const thumbsDir = clipPath.toLowerCase().includes("clipx videos") ? "saved clips thumbs" : "thumbs";
  return path.join(app.getPath("userData"), thumbsDir, `${path.basename(clipPath, path.extname(clipPath))}.jpg`);
}

async function deleteClipFile(clipPath) {
  try {
    const thumbnailPaths = [
      getCachedThumbnailPath(clipPath),
      getThumbnailPath(clipPath),
    ];

    await waitForTracksJob(clipPath);
    await fs.promises.unlink(clipPath);

    for (const thumbPath of thumbnailPaths) {
      if (!thumbPath) continue;
      try {
        await fs.promises.unlink(thumbPath);
      } catch (error) {
        if (error.code !== "ENOENT") {
          console.error(`Failed to delete thumbnail at ${thumbPath}:`, error);
        }
      }
    }

    const clipDir = path.dirname(clipPath);
    markIndexedClipMissing(clipPath, { emitChange: true });
    const clipsData = await getClipDataFromDir(clipDir);
    const updatedClips = clipsData.clips.filter((item) => item.path !== clipPath);
    await fs.promises.writeFile(getLegacyClipDataPath(), JSON.stringify({ clips: updatedClips }, null, 2), "utf-8");
  } catch (error) {
    console.error(`Failed to delete clip at ${clipPath}:`, error);
    throw new Error(`Failed to delete clip: ${error.message}`);
  }

}

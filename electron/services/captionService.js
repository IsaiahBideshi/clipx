import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { app } from "electron";
import ffmpegStaticPath from "ffmpeg-static";

import {
  areCaptionClipsValid,
  CAPTION_DOWNLOADS,
  cutAudio,
  DETECTOR_FILE,
  ENGINE_DIR,
  ENGINE_ZIP,
  findSpeech,
  getAudioLength,
  getDecodeArgs,
  MODEL_FILE,
  MODEL_NAME,
  placeWords,
  toWav,
} from "../utils/captions.js";
import { downloadFile } from "../utils/clipDownload.js";
import { getMediaInfo, resolveFfmpegPath } from "../utils/ffmpeg.js";
import { renameWithRetry } from "../utils/videoFiles.js";

const FFMPEG = resolveFfmpegPath(ffmpegStaticPath);
const TAR = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
const MISSING_DLL_EXIT_CODE = 0xc0000135;
const INSTALLED_FILES = [ENGINE_DIR, DETECTOR_FILE, MODEL_FILE];

function getCaptionsDir() {
  return path.join(app.getPath("userData"), "captions");
}

function getEnginePath(name) {
  return path.join(getCaptionsDir(), ENGINE_DIR, "Release", name);
}

function run(command, args, { signal, cwd, onOutput = () => {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, signal, windowsHide: true });
    const stdout = [];
    let errors = "";
    try {
      os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {}
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => {
      errors = `${errors}${chunk}`.slice(-2000);
      onOutput(String(chunk));
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout));
      } else if (code === MISSING_DLL_EXIT_CODE) {
        reject(new Error("Auto captions need Microsoft's Visual C++ Redistributable (x64). Install it from Microsoft's website and try again."));
      } else {
        console.error(`ClipX: ${path.basename(command)} failed (${code}):`, errors);
        reject(new Error("Couldn't make captions for this clip. Try again."));
      }
    });
  });
}

export function areCaptionsInstalled() {
  return INSTALLED_FILES.every((name) => fs.existsSync(path.join(getCaptionsDir(), name)));
}

async function install(onProgress, signal) {
  const dir = getCaptionsDir();
  await fs.promises.mkdir(dir, { recursive: true });
  for (const name of await fs.promises.readdir(dir)) {
    if (!INSTALLED_FILES.includes(name)) {
      await fs.promises.rm(path.join(dir, name), { recursive: true, force: true });
    }
  }

  const missing = CAPTION_DOWNLOADS.filter(({ file }) => !fs.existsSync(path.join(dir, file === ENGINE_ZIP ? ENGINE_DIR : file)));
  const total = missing.reduce((sum, { size }) => sum + size, 0);
  let done = 0;
  for (const { file, url, sha256, size } of missing) {
    console.info(`ClipX: Downloading ${file} for captions.`);
    try {
      await downloadFile(url, path.join(dir, file), { signal, sha256, onProgress: (percent) => onProgress(Math.floor((done * 100 + size * percent) / total)) });
    } catch (error) {
      if (!signal?.aborted) {
        console.error(`ClipX: Failed to download ${file}:`, error);
      }
      throw new Error("Couldn't download auto captions. Check your internet connection and try again.");
    }
    done += size;
  }

  if (missing.some(({ file }) => file === ENGINE_ZIP)) {
    const partDir = path.join(dir, `${ENGINE_DIR}.part`);
    await fs.promises.mkdir(partDir, { recursive: true });
    await run(TAR, ["-xf", path.join(dir, ENGINE_ZIP), "-C", partDir], { signal });
    await renameWithRetry(partDir, path.join(dir, ENGINE_DIR));
    await fs.promises.rm(path.join(dir, ENGINE_ZIP), { force: true });
  }
}

async function getWords({ path: clipPath, track, ranges }, workName, onProgress, signal) {
  const { hasAudio } = await getMediaInfo(clipPath);
  if (!hasAudio) {
    return [];
  }

  const offset = Math.min(...ranges.map(({ start }) => start));
  const audio = await run(FFMPEG, getDecodeArgs(clipPath, track, offset, Math.max(...ranges.map(({ end }) => end))), { signal });
  const cwd = getCaptionsDir();
  const workDir = path.join(cwd, workName);
  await fs.promises.writeFile(path.join(workDir, "clip.wav"), toWav(audio));
  const detected = await run(getEnginePath("whisper-vad-speech-segments.exe"), ["-vm", DETECTOR_FILE, "-f", path.join(workName, "clip.wav"), "-np"], { cwd, signal });
  const usedRanges = ranges.map(({ start, end }) => ({ start: start - offset, end: end - offset }));
  const spans = findSpeech(String(detected), usedRanges, getAudioLength(audio));
  if (!spans.length) {
    return [];
  }

  await fs.promises.writeFile(path.join(workDir, "speech.wav"), toWav(cutAudio(audio, spans)));
  const language = app.getPreferredSystemLanguages()[0]?.startsWith("en") ? "en" : "auto";
  await run(getEnginePath("whisper-cli.exe"), [
    "-m", MODEL_FILE,
    "-f", path.join(workName, "speech.wav"),
    "-l", language,
    "-t", String(Math.ceil(os.availableParallelism() / 2)),
    "-ml", "1",
    "-sow",
    "-dtw", MODEL_NAME,
    "-nfa",
    "-sns",
    "-np",
    "-pp",
    "-ojf",
    "-of", path.join(workName, "words"),
  ], {
    cwd,
    signal,
    onOutput: (text) => {
      const percent = /progress =\s*(\d+)%/.exec(text)?.[1];
      if (percent) {
        onProgress(Number(percent));
      }
    },
  });
  const { transcription } = JSON.parse(await fs.promises.readFile(path.join(workDir, "words.json"), "utf8"));
  return placeWords(transcription, spans, offset);
}

export async function createCaptions({ clips } = {}, onProgress = () => {}, signal = null) {
  if (!areCaptionClipsValid(clips)) {
    throw new TypeError("create-captions: Invalid clips");
  }

  await install(onProgress, signal);
  onProgress(0, true);
  const workDir = await fs.promises.mkdtemp(path.join(getCaptionsDir(), "work-"));
  try {
    const results = [];
    for (const [index, clip] of clips.entries()) {
      const words = await getWords(clip, path.basename(workDir), (percent) => onProgress(Math.floor((index * 100 + percent) / clips.length), true), signal);
      results.push({ path: clip.path, words });
    }
    return results;
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

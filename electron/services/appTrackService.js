import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import ffmpegPath from "ffmpeg-static";

import { resolveFfmpegPath } from "../utils/ffmpeg.js";
import { APP_CHANNELS, APP_SAMPLE_RATE, AUDIBLE_LEVEL, findOffset, getMediaSegments, mixAppTrack, parseDuration, readChunkedTrack, readWav, writeWav } from "../utils/appTracks.js";

const FFMPEG = resolveFfmpegPath(ffmpegPath);
const ANALYSIS_RATE = 8000;
const SEARCH_SECONDS = 5;
const ALIGN_SECONDS = 30;
const MIN_CORRELATION = 0.5;

function runFfmpeg(args, { allowFailure = false, input = null } = {}) {
  const child = spawn(FFMPEG, ["-hide_banner", ...args], { windowsHide: true });
  try {
    os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {}
  const feeding = input ? pipeline(Readable.from(input), child.stdin) : Promise.resolve();
  feeding.catch(() => {});
  const done = new Promise((resolve, reject) => {
    const chunks = [];
    let errors = "";
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 || allowFailure) {
        resolve({ stdout: Buffer.concat(chunks), stderr: errors });
      } else {
        reject(new Error(`ffmpeg exited with code ${code}: ${errors.trim().split("\n").slice(-3).join(" ")}`));
      }
    });
  });
  return done.then(async (result) => {
    await feeding;
    return result;
  });
}

const ENCODE_ARGS = ["-c:a", "aac", "-aac_coder", "fast", "-b:a", "160k"];

async function encodeChunkedTrack(files, segments, outputPath) {
  let audible = false;
  async function* blocks() {
    for await (const block of readChunkedTrack(files, segments)) {
      audible ||= block.some((value) => Math.abs(value) >= AUDIBLE_LEVEL);
      yield Buffer.from(block.buffer, block.byteOffset, block.byteLength);
    }
  }
  await runFfmpeg(["-loglevel", "error", "-y", "-f", "s16le", "-ar", String(APP_SAMPLE_RATE), "-ac", String(APP_CHANNELS), "-i", "pipe:0", ...ENCODE_ARGS, outputPath], { input: blocks() });
  return audible;
}

async function decodeMono(input, stream, from = null, seconds = null) {
  const range = from === null ? [] : ["-ss", String(from), "-t", String(seconds)];
  const { stdout } = await runFfmpeg(["-loglevel", "error", ...range, "-i", input, "-map", stream, "-ac", "1", "-ar", String(ANALYSIS_RATE), "-f", "f32le", "-"]);
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length));
}

function groupCaptures(captures, apps, game) {
  const groups = new Map();
  for (const capture of captures) {
    const app = apps.get(capture.pid) || { name: `App ${capture.pid}`, exe: "" };
    const isGame = Boolean(game?.exe) && app.exe.toLowerCase() === game.exe.toLowerCase();
    const name = isGame ? game.name || app.name : app.name;
    if (!groups.has(name.toLowerCase())) {
      groups.set(name.toLowerCase(), { name, exe: app.exe, kind: isGame ? "game" : "app", captures: [] });
    }
    groups.get(name.toLowerCase()).captures.push(capture);
  }
  return [...groups.values()].sort((a, b) => (a.kind === "game" ? -1 : b.kind === "game" ? 1 : a.name.localeCompare(b.name)));
}

async function findClipStart(clipPath, mixPath, mixStartFrame, clipEndFrame, duration, pauses) {
  const ratio = APP_SAMPLE_RATE / ANALYSIS_RATE;
  const source = await decodeMono(mixPath, "0:a:0");
  const expected = Math.round((mixStartFrame - (clipEndFrame - duration * APP_SAMPLE_RATE)) / ratio);
  const range = SEARCH_SECONDS * ANALYSIS_RATE;

  const lastResume = Math.max(0, ...pauses.map((pause) => pause.to).filter((to) => to < clipEndFrame));
  const unpausedSeconds = lastResume ? (clipEndFrame - lastResume) / APP_SAMPLE_RATE : duration;
  let match = { offset: expected, correlation: 0 };
  if (duration > ALIGN_SECONDS * 2 || unpausedSeconds < duration) {
    const from = Math.max(0, Math.ceil(duration - Math.min(ALIGN_SECONDS, unpausedSeconds)));
    const shift = from * ANALYSIS_RATE;
    if (from < duration) {
      const tail = findOffset(source, await decodeMono(clipPath, "0:a:0", from, duration - from), ANALYSIS_RATE, expected - shift, range);
      match = { offset: tail.offset + shift, correlation: tail.correlation };
    }
  }
  if (match.correlation < MIN_CORRELATION && unpausedSeconds >= duration) {
    match = findOffset(source, await decodeMono(clipPath, "0:a:0"), ANALYSIS_RATE, expected, range);
  }

  if (match.correlation < MIN_CORRELATION) {
    console.warn(`ClipX: Lined up the app tracks by the save time (the full mix only matched ${match.correlation.toFixed(2)}).`);
    return mixStartFrame - expected * ratio;
  }
  console.info(`ClipX: Lined up the app tracks ${Math.round(((match.offset - expected) / ANALYSIS_RATE) * 1000)} ms from the save time (match ${match.correlation.toFixed(2)}).`);
  return mixStartFrame - match.offset * ratio;
}

export async function buildAppTracks({ clipPath, dumpDir, clipEndFrame, pauses = [], apps, game, firstIndex, outputPath }) {
  const index = JSON.parse(await fs.promises.readFile(path.join(dumpDir, "index.json"), "utf8"));
  const chunked = !index.captures;
  const entries = chunked
    ? (await fs.promises.readdir(dumpDir)).filter((file) => file.endsWith(".chunks")).map((file) => ({ pid: Number.parseInt(file, 10), file }))
    : index.captures;
  if (!index.mix || !entries.length) {
    return [];
  }

  const { stderr } = await runFfmpeg(["-i", clipPath], { allowFailure: true });
  const duration = parseDuration(stderr);
  if (!duration) {
    throw new Error("Couldn't read the clip's duration.");
  }
  const clipFrames = Math.round(duration * APP_SAMPLE_RATE);
  const clipStartFrame = await findClipStart(clipPath, path.join(dumpDir, index.mix.file), index.mix.startFrame, clipEndFrame, duration, pauses);
  const segments = getMediaSegments(clipStartFrame, clipFrames, pauses);

  const tracks = [];
  const groups = groupCaptures(entries, apps, game);
  if (chunked) {
    const audible = await Promise.all(groups.map((group, i) => encodeChunkedTrack(
      group.captures.map((capture) => path.join(dumpDir, capture.file)),
      segments,
      path.join(dumpDir, `track-${i}.m4a`),
    )));
    groups.forEach((group, i) => {
      if (audible[i]) {
        tracks.push({ index: firstIndex + tracks.length, name: group.name, kind: group.kind, exe: group.exe, file: path.join(dumpDir, `track-${i}`) });
      }
    });
  } else {
    for (const group of groups) {
      const captures = [];
      for (const capture of group.captures) {
        const { samples } = readWav(await fs.promises.readFile(path.join(dumpDir, capture.file)));
        captures.push({ samples, startFrame: capture.startFrame });
      }
      const samples = mixAppTrack(captures, segments);
      if (samples) {
        const file = path.join(dumpDir, `track-${tracks.length}`);
        await fs.promises.writeFile(`${file}.wav`, writeWav(samples));
        tracks.push({ index: firstIndex + tracks.length, name: group.name, kind: group.kind, exe: group.exe, file });
      }
    }
    await Promise.all(tracks.map((track) => runFfmpeg(["-loglevel", "error", "-y", "-i", `${track.file}.wav`, ...ENCODE_ARGS, `${track.file}.m4a`])));
  }
  if (!tracks.length) {
    return [];
  }

  const existing = firstIndex - 1;
  await runFfmpeg([
    "-loglevel", "error",
    "-y",
    "-i", clipPath,
    ...tracks.flatMap((track) => ["-i", `${track.file}.m4a`]),
    "-map", "0:v",
    ...Array.from({ length: existing }, (_track, i) => ["-map", `0:a:${i}`]).flat(),
    ...tracks.flatMap((_track, i) => ["-map", `${i + 1}:a`]),
    "-c", "copy",
    ...tracks.flatMap((track, i) => [`-metadata:s:a:${existing + i}`, `title=${track.name}`]),
    "-f", "mp4",
    outputPath,
  ]);
  return tracks.map(({ file: _file, ...track }) => track);
}

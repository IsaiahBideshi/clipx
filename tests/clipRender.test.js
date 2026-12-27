import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import { renderClip, renderClipSegment } from "../electron/utils/clipRender.js";

const run = promisify(execFile);
ffmpeg.setFfmpegPath(ffmpegPath);

let dir;
let clipPath;
let screenPath;
before(async () => {
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "clipx-save-test-"));
  clipPath = path.join(dir, "clip.mp4");
  screenPath = path.join(dir, "Screen 2.mp4");
  const video = ["-f", "lavfi", "-i", "testsrc=duration=4:size=320x240:rate=30"];
  const tone = (frequency) => ["-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=4`];
  await run(ffmpegPath, [
    ...video, ...tone(440), ...tone(660), ...tone(880),
    "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:a",
    "-c:v", "mpeg4", "-g", "15", "-c:a", "aac", clipPath,
  ]);
  await run(ffmpegPath, [...video, "-c:v", "mpeg4", "-g", "15", screenPath]);
});
after(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true });
});

async function getStreams(filePath) {
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", filePath]).catch((error) => error);
  return [...stderr.matchAll(/Stream #\d+:\d+.*?: (Video|Audio): (\w+)/g)].map(([, type, codec]) => `${type} ${codec}`);
}

test("saving a trim copies the video instead of re-encoding it", async () => {
  const outputPath = path.join(dir, "trim.mp4");
  await renderClipSegment(clipPath, 1, 3, outputPath);
  assert.deepEqual(await getStreams(outputPath), ["Video mpeg4", "Audio aac"]);
});

test("cancelling stops the render even before ffmpeg has started", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    renderClipSegment(clipPath, 1, 3, path.join(dir, "cancelled.mp4"), null, null, controller.signal),
    /killed/,
  );
});

test("saving a custom audio mix still copies the video", async () => {
  const outputPath = path.join(dir, "mix.mp4");
  await renderClipSegment(clipPath, 1, 3, outputPath, [
    { index: 2, volume: 0.5 },
    { index: 3, volume: 0 },
  ]);
  assert.deepEqual(await getStreams(outputPath), ["Video mpeg4", "Audio aac"]);
});

test("saving a screen file copies its video with the clip's audio", async () => {
  const outputPath = path.join(dir, "screen.mp4");
  await renderClipSegment(screenPath, 1, 3, outputPath, null, { audioPath: clipPath, shift: 0 });
  assert.deepEqual(await getStreams(outputPath), ["Video mpeg4", "Audio aac"]);
});

const CUTS = [{ start: 0.51, end: 1.02, at: 0.51 }, { start: 2, end: 2.5, at: 1.02 }, { start: 3.25, end: 4, at: 1.52 }];
const CUT_SECONDS = 53 / 30;

function range(from, to) {
  return Array.from({ length: to - from }, (_value, index) => from + index);
}

const getInfo = async () => ({ frameRate: 30, bitrate: null, hasAudio: true });

async function getFrames(filePath) {
  const { stdout } = await run(
    ffmpegPath,
    ["-loglevel", "error", "-i", filePath, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    { encoding: "buffer" },
  );
  return [...stdout].map((luma) => Math.round((luma * 219) / 255 / 2));
}

async function renderCounted(sections, fileName, options = {}) {
  const countedPath = path.join(dir, "counted.mp4");
  await run(ffmpegPath, [
    "-y",
    "-f", "lavfi", "-i", "color=black:size=64x64:rate=25:duration=4,format=yuv420p,geq=lum='16+N*2':cb=128:cr=128",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
    "-c:v", "libx264", "-qp", "0", "-g", "250", "-c:a", "aac", countedPath,
  ]);
  const outputPath = path.join(dir, fileName);
  await renderClip(countedPath, sections, outputPath, { getInfo: async () => ({ frameRate: 25, width: 64, height: 64, bitrate: null, hasAudio: true }), ...options });
  return outputPath;
}

async function getDuration(filePath, stream) {
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", filePath, "-map", `0:${stream}`, "-f", "null", "-"]);
  return Number([...stderr.matchAll(/time=00:00:([\d.]+)/g)].pop()[1]);
}

test("cutting out parts keeps exactly the frames that are left, with matching sound", async () => {
  const percents = [];
  const outputPath = await renderCounted(CUTS, "cut.mp4.part", { onProgress: (percent) => percents.push(percent) });

  assert.deepEqual(await getStreams(outputPath), ["Video h264", "Audio aac"]);
  const frames = [...range(12, 25), ...range(50, 62), ...range(81, 100)];
  assert.deepEqual(await getFrames(outputPath), frames);
  assert.ok(Math.abs((await getDuration(outputPath, "a")) - frames.length / 25) < 0.05);
  assert.ok(percents.every((percent) => percent > 0 && percent < 100));
});

test("a gap between parts is black and silent, and parts can be in any order", async () => {
  const outputPath = await renderCounted([{ start: 2, end: 2.4, at: 1 }, { start: 1, end: 1.4, at: 2.4 }], "gap.mp4");
  assert.deepEqual(await getFrames(outputPath), [...range(50, 60), ...Array(25).fill(0), ...range(25, 35)]);

  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", outputPath, "-af", "silencedetect=noise=-50dB:d=0.5", "-f", "null", "-"]);
  assert.ok(Math.abs(Number(/silence_start: ([\d.]+)/.exec(stderr)[1]) - 0.4) < 0.05);
  assert.ok(Math.abs(Number(/silence_end: ([\d.]+)/.exec(stderr)[1]) - 1.4) < 0.05);
});

test("cutting works with a screen file, a custom mix and no sound", async () => {
  const outputPath = path.join(dir, "cut-screen.mp4");
  const cuts = CUTS.map((section) => ({ ...section, screen: { path: screenPath, shift: -0.5 } }));
  await renderClip(clipPath, cuts, outputPath, { getInfo, mix: [{ index: 2, volume: 0.5 }, { index: 3, volume: 1 }] });
  assert.deepEqual(await getStreams(outputPath), ["Video h264", "Audio aac"]);
  assert.ok(Math.abs((await getDuration(outputPath, "a")) - CUT_SECONDS) < 0.05);

  const silentPath = path.join(dir, "cut-silent.mp4");
  await renderClip(screenPath, CUTS, silentPath, { getInfo: async () => ({ frameRate: null, bitrate: 2_000_000, hasAudio: false }) });
  assert.deepEqual(await getStreams(silentPath), ["Video h264"]);
});

async function getSilences(filePath) {
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", filePath, "-af", "silencedetect=noise=-50dB:d=0.2", "-f", "null", "-"]);
  return [...stderr.matchAll(/silence_start: ([\d.-]+)[^]*?silence_end: ([\d.]+)/g)].map(([, from, to]) => [Number(from), Number(to)]);
}

function assertClose(actual, expected, tolerance = 0.06) {
  assert.equal(actual.length, expected.length, JSON.stringify(actual));
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= tolerance, `${JSON.stringify(actual)} isn't ${JSON.stringify(expected)}`));
}

test("each part plays at its own speed for its exact length", async () => {
  const outputPath = await renderCounted([
    { start: 0, end: 1, at: 0 },
    { start: 1, end: 2, at: 1, speed: 2, muted: true },
    { start: 2, end: 2.4, at: 1.7, speed: 0.25 },
  ], "speed.mp4");

  const frames = await getFrames(outputPath);
  assert.equal(frames.length, 25 + 13 + 5 + 40);
  assert.deepEqual(frames.slice(0, 25), range(0, 25));
  assertClose(frames.slice(25, 38), Array.from({ length: 13 }, (_value, index) => Math.min(49, 25 + index * 2)), 1);
  assert.deepEqual(frames.slice(38, 43), Array(5).fill(0));
  assertClose(frames.slice(43), Array.from({ length: 40 }, (_value, index) => 50 + index / 4), 1);
  assert.ok(Math.abs((await getDuration(outputPath, "a")) - frames.length / 25) < 0.05);

  const silences = await getSilences(outputPath);
  assertClose(silences.flat(), [1, 1.72]);
});

test("a sped up clip without cuts is encoded, a muted one is copied without sound", async () => {
  const fastPath = await renderCounted([{ start: 0, end: 4, at: 0, speed: 4 }], "fast.mp4");
  assert.equal((await getFrames(fastPath)).length, 25);

  const mutedPath = path.join(dir, "muted.mp4");
  await renderClip(clipPath, [{ start: 1, end: 3, at: 1, muted: true }], mutedPath, { getInfo, mix: [{ index: 2, volume: 0.5 }] });
  assert.deepEqual(await getStreams(mutedPath), ["Video mpeg4"]);
});

async function getColors(filePath, time) {
  const { stdout } = await run(
    ffmpegPath,
    ["-loglevel", "error", "-ss", String(time), "-i", filePath, "-frames:v", "1", "-vf", "scale=9:9:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { encoding: "buffer" },
  );
  const getColor = (column) => {
    const channels = [...stdout.subarray((4 * 9 + column) * 3, (4 * 9 + column) * 3 + 3)];
    return Math.max(...channels) > 60 ? ["red", "green", "blue"][channels.indexOf(Math.max(...channels))] : "black";
  };
  return { left: getColor(0), middle: getColor(4) };
}

test("parts can switch between screens of different sizes and rates, also cut to 9:16", async () => {
  const bars = async (name, size, rate, colors) => {
    const filePath = path.join(dir, name);
    const [width, height] = size;
    await run(ffmpegPath, [
      ...colors.flatMap((color) => ["-f", "lavfi", "-i", `color=${color}:size=${width / 2}x${height}:rate=${rate}:duration=3`]),
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-filter_complex", "[0:v][1:v]hstack[v]", "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", filePath,
    ]);
    return filePath;
  };
  const widePath = await bars("wide.mp4", [640, 360], 60, ["red", "blue"]);
  const squarePath = await bars("square.mp4", [320, 320], 30, ["lime", "blue"]);
  const infos = {
    [widePath]: { frameRate: 60, width: 640, height: 360, bitrate: null, hasAudio: true },
    [squarePath]: { frameRate: 30, width: 320, height: 320, bitrate: null, hasAudio: false },
  };
  const options = { getInfo: async (filePath) => infos[filePath] };
  const sections = [{ start: 0, end: 1, at: 0, crop: 0 }, { start: 1, end: 2, at: 1, crop: 1, screen: { path: squarePath, shift: 0 } }];

  const mixedPath = path.join(dir, "mixed.mp4");
  await renderClip(widePath, sections, mixedPath, options);
  assert.equal((await getFrames(mixedPath)).length, 120);
  assert.equal((await getColors(mixedPath, 0.5)).left, "red");
  assert.equal((await getColors(mixedPath, 1.5)).left, "black");

  const verticalPath = path.join(dir, "vertical.mp4");
  await renderClip(widePath, sections, verticalPath, { ...options, vertical: true });
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", verticalPath]).catch((error) => error);
  assert.match(stderr, /, 202x360[ ,]/);
  assert.deepEqual(await getColors(verticalPath, 0.5), { left: "red", middle: "red" });
  assert.deepEqual(await getColors(verticalPath, 1.5), { left: "green", middle: "blue" });
  assert.deepEqual(await getSilences(verticalPath), []);
});

test("text pictures cover the video for exactly their time, in both shapes", async () => {
  const videoPath = path.join(dir, "plain.mp4");
  await run(ffmpegPath, [
    "-f", "lavfi", "-i", "color=blue:size=640x360:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", videoPath,
  ]);
  const draw = async (name, filter) => {
    const filePath = path.join(dir, name);
    await run(ffmpegPath, ["-f", "lavfi", "-i", `color=black@0:size=1280x720,format=rgba,${filter}`, "-frames:v", "1", filePath]);
    return new Uint8Array(await fs.promises.readFile(filePath));
  };
  const blank = await draw("blank.png", "null");
  const leftHalf = await draw("left.png", "drawbox=w=640:h=720:color=red@1:t=fill:replace=1");
  const info = { frameRate: 30, width: 640, height: 360, bitrate: null, hasAudio: true };
  const pictures = [{ length: 0.517, png: blank }, { length: 1, png: leftHalf }, { length: 1.483, png: blank }];
  const sections = [{ start: 0.5, end: 1.5, at: 0.5 }, { start: 2, end: 3, at: 2.5 }];
  const existing = (await fs.promises.readdir(os.tmpdir())).filter((name) => name.startsWith("clipx-text-"));

  for (const vertical of [false, true]) {
    const outputPath = path.join(dir, `text-${vertical}.mp4`);
    await renderClip(videoPath, sections, outputPath, { getInfo: async () => info, vertical, pictures });
    const lumas = await getFrames(outputPath);
    assert.equal(lumas.length, 90);
    const covered = lumas.flatMap((luma, index) => (luma > lumas[index < 30 || index >= 60 ? 0 : 59] + 3 ? [index] : []));
    assert.deepEqual([covered[0], covered.at(-1), covered.length], [16, 45, 30]);
    assert.equal((await getColors(outputPath, 0.8)).left, "red");
    assert.equal((await getColors(outputPath, 0.3)).left, "blue");
    assert.equal((await getColors(outputPath, 1.2)).left, "red");
    assert.equal((await getColors(outputPath, 1.8)).left, "black");
  }

  const left = (await fs.promises.readdir(os.tmpdir())).filter((name) => name.startsWith("clipx-text-") && !existing.includes(name));
  assert.deepEqual(left, []);
});

test("a split without a cut still copies the video", async () => {
  const outputPath = path.join(dir, "split.mp4");
  await renderClip(clipPath, [{ start: 1, end: 2, at: 1 }, { start: 2, end: 3, at: 2 }], outputPath, { getInfo });
  assert.deepEqual(await getStreams(outputPath), ["Video mpeg4", "Audio aac"]);
});

test("cancelling stops a cut", async () => {
  const controller = new AbortController();
  const rendering = renderClip(clipPath, CUTS, path.join(dir, "cut-cancelled.mp4"), { getInfo, signal: controller.signal });
  controller.abort();
  await assert.rejects(rendering, /killed/);
});

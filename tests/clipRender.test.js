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

async function renderCounted(sections, fileName, onProgress) {
  const countedPath = path.join(dir, "counted.mp4");
  await run(ffmpegPath, [
    "-y",
    "-f", "lavfi", "-i", "color=black:size=64x64:rate=25:duration=4,format=yuv420p,geq=lum='16+N*2':cb=128:cr=128",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
    "-c:v", "libx264", "-qp", "0", "-g", "250", "-c:a", "aac", countedPath,
  ]);
  const outputPath = path.join(dir, fileName);
  await renderClip(countedPath, sections, outputPath, { getInfo: async () => ({ frameRate: 25, bitrate: null, hasAudio: true }), onProgress });
  return outputPath;
}

async function getDuration(filePath, stream) {
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", filePath, "-map", `0:${stream}`, "-f", "null", "-"]);
  return Number([...stderr.matchAll(/time=00:00:([\d.]+)/g)].pop()[1]);
}

test("cutting out parts keeps exactly the frames that are left, with matching sound", async () => {
  const percents = [];
  const outputPath = await renderCounted(CUTS, "cut.mp4.part", (percent) => percents.push(percent));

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
  await renderClip(screenPath, CUTS, outputPath, { getInfo, mix: [{ index: 2, volume: 0.5 }, { index: 3, volume: 1 }], screen: { audioPath: clipPath, shift: -0.5 } });
  assert.deepEqual(await getStreams(outputPath), ["Video h264", "Audio aac"]);
  assert.ok(Math.abs((await getDuration(outputPath, "a")) - CUT_SECONDS) < 0.05);

  const silentPath = path.join(dir, "cut-silent.mp4");
  await renderClip(screenPath, CUTS, silentPath, { getInfo: async () => ({ frameRate: null, bitrate: 2_000_000, hasAudio: false }) });
  assert.deepEqual(await getStreams(silentPath), ["Video h264"]);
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

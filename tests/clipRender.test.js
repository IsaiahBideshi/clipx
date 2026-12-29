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
import { getImageSpans } from "../src/lib/images.js";
import { getFrameTime } from "../src/lib/sections.js";
import { getVisibleTexts } from "../src/lib/texts.js";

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

test("a mix ends on time when its first track is shorter than the others", async () => {
  const sourcePath = path.join(dir, "uneven.mp4");
  await run(ffmpegPath, ["-i", clipPath, "-map", "0", "-c", "copy", "-filter_complex", "[0:a:1]atrim=duration=3.5[short]", "-map", "-0:a:1", "-map", "-0:a:2", "-map", "[short]", "-map", "0:a:2", "-c:a:1", "aac", sourcePath]);
  const mix = [{ index: 2, volume: 0.5 }, { index: 3, volume: 1 }];
  const render = async (name, sections, sounds) => {
    const outputPath = path.join(dir, name);
    await renderClip(sourcePath, sections, outputPath, { getInfo, mix, sounds, signal: AbortSignal.timeout(20_000) });
    assert.ok(Math.abs((await getDuration(outputPath, "a")) - 2) < 0.05);
    assert.deepEqual(await getSilences(outputPath), []);
  };

  await render("uneven-cut.mp4", [{ start: 0, end: 1, at: 0 }, { start: 3, end: 4, at: 1 }]);
  await render("uneven-sounds.mp4", [{ start: 2, end: 4, at: 2 }], [{ ...(await makeSound()), at: 2.5, length: 0.5 }]);
});

async function getSilences(filePath) {
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", filePath, "-af", "silencedetect=noise=-50dB:d=0.2", "-f", "null", "-"]);
  return [...stderr.matchAll(/silence_start: ([\d.-]+)[^]*?silence_end: ([\d.]+)/g)].map(([, from, to]) => [Number(from), Number(to)]);
}

function assertClose(actual, expected, tolerance = 0.06) {
  assert.equal(actual.length, expected.length, JSON.stringify(actual));
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= tolerance, `${JSON.stringify(actual)} isn't ${JSON.stringify(expected)}`));
}

async function getPeak(filePath, start, duration) {
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", filePath, "-af", `atrim=start=${start}:duration=${duration},volumedetect`, "-f", "null", "-"]);
  return Number(/max_volume: ([-\d.]+) dB/.exec(stderr)[1]);
}

async function makeSound() {
  const soundPath = path.join(dir, "sound.wav");
  await run(ffmpegPath, ["-y", "-f", "lavfi", "-i", "sine=frequency=990:duration=2,volume=4", "-ac", "1", soundPath]);
  return { path: soundPath, name: "sound", from: 0, gain: 1, fadeIn: 0, fadeOut: 0 };
}

test("adding sounds to a trim copies the video, with or without the clip's own sound", async () => {
  const sound = { ...(await makeSound()), at: 1.5, length: 0.5 };
  const render = async (name, source, section, hasAudio) => {
    const outputPath = path.join(dir, name);
    await renderClip(source, [{ start: 1, end: 3, at: 1, ...section }], outputPath, { getInfo: async () => ({ ...(await getInfo()), hasAudio }), sounds: [sound] });
    assert.deepEqual(await getStreams(outputPath), ["Video mpeg4", "Audio aac"]);
    assert.ok(Math.abs((await getDuration(outputPath, "a")) - 2) < 0.05);
    return outputPath;
  };

  const mutedPath = await render("sound-muted.mp4", clipPath, { muted: true }, true);
  const mixedPath = await render("sound-mixed.mp4", clipPath, {}, true);
  const silentPath = await render("sound-silent.mp4", screenPath, {}, false);
  const screenAudioPath = await render("sound-screen.mp4", clipPath, { screen: { path: screenPath, shift: -1.5 } }, true);
  assertClose((await getSilences(mutedPath)).flat(), [0, 0.5, 1, 2]);
  assertClose((await getSilences(silentPath)).flat(), [0, 0.5, 1, 2]);
  assert.deepEqual(await getSilences(mixedPath), []);
  assertClose((await getSilences(screenAudioPath)).flat(), [0, 0.5]);
  assertClose([await getPeak(mutedPath, 0.6, 0.3)], [await getPeak(sound.path, 0.6, 0.3)], 0.5);
});

test("sounds keep their place over cuts and gaps, with their own trim, volume and fades", async () => {
  const sound = await makeSound();
  const outputPath = await renderCounted([{ start: 0, end: 1, at: 1, muted: true }, { start: 2, end: 3, at: 3, speed: 0.5, muted: true }], "sounds.mp4", {
    sounds: [
      { ...sound, at: 0.5, from: 0.2, length: 0.9 },
      { ...sound, at: 1.8, length: 1.6, gain: 0.5, fadeIn: 0.8 },
      { ...sound, at: 4.5, length: 1.5 },
    ],
  });
  assert.ok(Math.abs((await getDuration(outputPath, "a")) - 4) < 0.05);
  assertClose((await getSilences(outputPath)).flat(), [0.4, 0.8, 2.4, 3.5]);
  const loud = await getPeak(outputPath, 0.1, 0.2);
  assertClose([await getPeak(outputPath, 2, 0.3) - loud, await getPeak(outputPath, 1.15, 0.05) - loud], [-6, -12], 1);
});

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

async function drawPng(width, height, filter) {
  const { stdout } = await run(
    ffmpegPath,
    ["-loglevel", "error", "-f", "lavfi", "-i", `color=black@0:size=${width}x${height},format=rgba,${filter}`, "-frames:v", "1", "-c:v", "png", "-f", "image2pipe", "-"],
    { encoding: "buffer" },
  );
  return new Uint8Array(stdout);
}

async function getPointColors(filePath, x, y) {
  const { stdout } = await run(
    ffmpegPath,
    ["-loglevel", "error", "-i", filePath, "-vf", `format=gbrp,crop=2:2:${x}:${y},scale=1:1`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { encoding: "buffer" },
  );
  return range(0, stdout.length / 3).map((index) => {
    const channels = [...stdout.subarray(index * 3, index * 3 + 3)];
    return Math.max(...channels) > 60 ? "rgb"[channels.indexOf(Math.max(...channels))] : "-";
  }).join("");
}

test("clips with their own size, frame rate and tracks are merged into one", async () => {
  const [addedPath, silentPath, outputPath, copiedPath] = ["added", "added-silent", "merged", "added-only"].map((name) => path.join(dir, `${name}.mp4`));
  const tone = (frequency, volume) => ["-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=2:sample_rate=44100,volume=${volume}`];
  await Promise.all([
    run(ffmpegPath, ["-f", "lavfi", "-i", "color=blue:duration=2:size=640x360:rate=60", ...tone(500, 1), ...tone(1500, 1), ...tone(3000, 1), "-map", "0", "-map", "1", "-map", "2", "-map", "3", "-c:v", "mpeg4", "-g", "15", "-c:a", "aac", "-ac", "1", addedPath]),
    run(ffmpegPath, ["-f", "lavfi", "-i", "color=red:duration=1:size=640x360:rate=60", "-vf", "setsar=0", "-c:v", "mpeg4", silentPath]),
  ]);
  const infos = {
    [clipPath]: { frameRate: 30, bitrate: 2_000_000, hasAudio: true, width: 320, height: 240 },
    [addedPath]: { frameRate: 60, bitrate: 2_000_000, hasAudio: true, width: 640, height: 360 },
    [silentPath]: { frameRate: 60, bitrate: 2_000_000, hasAudio: false, width: 640, height: 360 },
  };
  const getSourceInfo = async (filePath) => infos[filePath];
  const clip = { path: addedPath, mix: [{ index: 2, volume: 0 }, { index: 3, volume: 1 }] };
  await renderClip(clipPath, [
    { start: 1, end: 2, at: 0 },
    { start: 0, end: 1, at: 1, clip },
    { start: 0, end: 1, at: 2, clip: { path: silentPath, mix: null } },
    { start: 1, end: 2, at: 3, clip },
  ], outputPath, { getInfo: getSourceInfo });

  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", outputPath, "-map", "0:v", "-f", "null", "-"]);
  assert.match(stderr, /640x360/);
  assert.equal(Number([...stderr.matchAll(/frame=\s*(\d+)/g)].pop()[1]), 240);
  assert.ok(Math.abs((await getDuration(outputPath, "a")) - 4) < 0.05);
  const { stdout } = await run(ffmpegPath, ["-loglevel", "error", "-i", outputPath, "-vf", "crop=2:2:320:180", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer" });
  const isColor = (frame, channel) => stdout[frame * 12 + channel] > 200 && stdout[frame * 12 + 2 - channel] < 60;
  assert.ok(isColor(60, 2) && isColor(119, 2) && isColor(120, 0) && isColor(179, 0) && isColor(180, 2) && isColor(239, 2) && !isColor(59, 2));
  const getLoudness = async (start, frequency) => {
    const { stderr: log } = await run(ffmpegPath, ["-hide_banner", "-i", outputPath, "-af", `atrim=start=${start}:duration=0.6,bandpass=f=${frequency}:w=60,volumedetect`, "-f", "null", "-"]);
    return Number(/mean_volume: ([-\d.]+) dB/.exec(log)[1]);
  };
  const [first, added, unmixed, muted, silent] = await Promise.all([getLoudness(0.2, 440), getLoudness(1.2, 3000), getLoudness(1.2, 500), getLoudness(1.2, 1500), getLoudness(2.2, 440)]);
  assert.ok(first > -30 && added > -30 && unmixed < -45 && muted < -45 && silent < -60, JSON.stringify([first, added, unmixed, muted, silent]));

  await renderClip(clipPath, [{ start: 0, end: 1.5, at: 0, clip: { path: addedPath, mix: null } }], copiedPath, { getInfo: getSourceInfo });
  assert.deepEqual(await getStreams(copiedPath), ["Video mpeg4", "Audio aac"]);
  const copied = await run(ffmpegPath, ["-hide_banner", "-i", copiedPath, "-f", "null", "-"]);
  assert.match(copied.stderr, /640x360/);
});

test("images play over the video at their own place, with later ones in front", async () => {
  const videoPath = path.join(dir, "black.mp4");
  await run(ffmpegPath, ["-f", "lavfi", "-i", "color=black:size=640x360:rate=30:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", videoPath]);
  const fill = (color) => drawPng(200, 100, `drawbox=color=${color}@1:t=fill:replace=1`);
  const blank = await drawPng(200, 100, "null");
  const loop = [{ length: 0.1, png: 1 }, { length: 0.2, png: 2 }];
  const layers = [
    { left: 100, top: 50, pngs: [blank, await fill("red"), await fill("lime")], spans: [{ length: 0.5, png: 0 }, ...loop, ...loop, ...loop, { length: 1, png: 0 }] },
    { left: 200, top: 50, pngs: [blank, await fill("blue")], spans: [{ length: 1, png: 0 }, { length: 0.2, png: 1 }, { length: 1, png: 0 }] },
  ];
  const outputPath = path.join(dir, "images.mp4");
  await renderClip(videoPath, [{ start: 0, end: 2, at: 0 }], outputPath, {
    getInfo: async () => ({ frameRate: 30, width: 640, height: 360, bitrate: null, hasAudio: false }),
    layers,
  });

  const gif = "rrrgggggg".repeat(3);
  assert.equal(await getPointColors(outputPath, 150, 100), "-".repeat(15) + gif + "-".repeat(18));
  assert.equal(await getPointColors(outputPath, 250, 100), "-".repeat(15) + gif.slice(0, 15) + "bbbbbb" + gif.slice(21) + "-".repeat(18));
  assert.equal(await getPointColors(outputPath, 350, 100), "-".repeat(30) + "bbbbbb" + "-".repeat(24));
  assert.equal(await getPointColors(outputPath, 150, 20), "-".repeat(60));
});

test("a one-frame image is saved on the same frame the preview shows it on", async () => {
  const videoPath = path.join(dir, "still.mp4");
  await run(ffmpegPath, ["-f", "lavfi", "-i", "color=black:size=320x180:rate=60:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", videoPath]);
  const parts = [{ start: 0.263, end: 0.911, at: 1, speed: 1 }, { start: 1.507, end: 2.2, at: 1.648, speed: 2 }, { start: 2.4, end: 2.71, at: 2.1, speed: 1 }];
  const pngs = [await drawPng(320, 180, "null"), await drawPng(320, 180, "drawbox=color=red@1:t=fill:replace=1")];
  const items = [1, 1.2041, 1.4175, 1.5, 1.7, 1.8312, 2.2, 2.41 - 1 / 60].map((at) => ({ kind: "image", at, length: 1 / 60 }));
  const layers = items.map((item) => ({
    left: 0,
    top: 0,
    pngs,
    spans: getImageSpans(item, [{ end: Infinity }], 1, 2.41).map(({ length, frame }) => ({ length, png: frame === null ? 0 : 1 })),
  }));
  const outputPath = path.join(dir, "one-frame.mp4");
  await renderClip(videoPath, parts, outputPath, { getInfo: async () => ({ frameRate: 60, width: 320, height: 180, bitrate: null, hasAudio: false }), layers });

  const saved = await getPointColors(outputPath, 100, 100);
  const show = (time) => (getVisibleTexts(items, getFrameTime(parts, time, () => 60, 60)).length ? "r" : "-");
  const opened = range(15, 54).map((frame) => show(Math.max(1, 1 + (frame + 0.5) / 60 - 0.263)));
  const ended = range(144, 162).map((frame) => show(2.1 + (frame + 0.5) / 60 - 2.4));
  assert.equal(saved.slice(0, 39), opened.join(""));
  assert.equal(saved.slice(-18), ended.join(""));
  assert.deepEqual([saved.slice(0, 39), saved.slice(39, -18), saved.slice(-18)].map((frames) => frames.replaceAll("-", "").length >= 2), [true, true, true]);
  assert.match(saved, /^r.*r$/);
});

test("text pictures cover the video for exactly their time, in both shapes", async () => {
  const videoPath = path.join(dir, "plain.mp4");
  await run(ffmpegPath, [
    "-f", "lavfi", "-i", "color=blue:size=640x360:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", videoPath,
  ]);
  const info = { frameRate: 30, width: 640, height: 360, bitrate: null, hasAudio: true };
  const spans = [{ length: 0.517, png: 0 }, { length: 1, png: 1 }, { length: 1.483, png: 0 }];
  const sections = [{ start: 0.5, end: 1.5, at: 0.5 }, { start: 2, end: 3, at: 2.5 }];
  const existing = (await fs.promises.readdir(os.tmpdir())).filter((name) => name.startsWith("clipx-layers-"));

  for (const vertical of [false, true]) {
    const outputPath = path.join(dir, `text-${vertical}.mp4`);
    const width = vertical ? 202 : 640;
    const pngs = [await drawPng(width, 360, "null"), await drawPng(width, 360, `drawbox=w=${width / 2}:h=360:color=red@1:t=fill:replace=1`)];
    await renderClip(videoPath, sections, outputPath, { getInfo: async () => info, vertical, layers: [{ left: 0, top: 0, pngs, spans }] });
    const lumas = await getFrames(outputPath);
    assert.equal(lumas.length, 90);
    const covered = lumas.flatMap((luma, index) => (luma > lumas[index < 30 || index >= 60 ? 0 : 59] + 3 ? [index] : []));
    assert.deepEqual([covered[0], covered.at(-1), covered.length], [16, 45, 30]);
    assert.equal((await getColors(outputPath, 0.8)).left, "red");
    assert.equal((await getColors(outputPath, 0.3)).left, "blue");
    assert.equal((await getColors(outputPath, 1.2)).left, "red");
    assert.equal((await getColors(outputPath, 1.8)).left, "black");
  }

  const left = (await fs.promises.readdir(os.tmpdir())).filter((name) => name.startsWith("clipx-layers-") && !existing.includes(name));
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

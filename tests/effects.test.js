import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import { areEffectsValid, getEffectBox, getPixelArea, getView } from "../electron/utils/clipEffects.js";
import { renderClip } from "../electron/utils/clipRender.js";
import { getSavedEffects, placePicture } from "../src/lib/effects.js";
import { getFrameTime } from "../src/lib/sections.js";
import { addText, getShownTexts, getTextRows, getVisibleTexts } from "../src/lib/texts.js";

const run = promisify(execFile);
ffmpeg.setFfmpegPath(ffmpegPath);

const FRAME = { width: 640, height: 360 };
const RATE = 30;
const FILES = {
  across: "color=black:size=640x360:rate=30:duration=2,format=yuv420p,geq=lum='16+200*X/W':cb=128:cr=128",
  down: "color=black:size=640x360:rate=30:duration=2,format=yuv420p,geq=lum='16+200*Y/H':cb=128:cr=128",
  stripes: "color=black:size=640x360:rate=30:duration=2,format=yuv420p,geq=lum='if(mod(floor(X/4),2),216,16)':cb=128:cr=128",
  red: "color=red:size=640x360:rate=30:duration=2,format=yuv420p",
};

let dir;
before(async () => {
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "clipx-effects-test-"));
  await Promise.all(Object.entries(FILES).map(([name, source]) => (
    run(ffmpegPath, ["-f", "lavfi", "-i", source, "-c:v", "libx264", "-qp", "0", path.join(dir, `${name}.mp4`)])
  )));
});
after(() => fs.promises.rm(dir, { recursive: true, force: true }));

async function render(name, effects, options = {}) {
  const outputPath = path.join(dir, `${name}-${Math.random()}.mp4`);
  const { sections = [{ start: 0, end: 2, at: 0 }], ...more } = options;
  await renderClip(path.join(dir, `${name}.mp4`), sections, outputPath, { getInfo: async () => ({ frameRate: RATE, ...FRAME, bitrate: null, hasAudio: false }), effects, ...more });
  return outputPath;
}

async function readFrames(filePath, x, y, width = 2, height = 2, format = "gray") {
  const { stdout } = await run(ffmpegPath, ["-loglevel", "error", "-i", filePath, "-vf", `crop=${width}:${height}:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", format, "-"], { encoding: "buffer" });
  const size = width * height * (format === "gray" ? 1 : 3);
  return Array.from({ length: stdout.length / size }, (_value, index) => [...stdout.subarray(index * size, (index + 1) * size)]);
}

const average = (values) => values.reduce((total, value) => total + value, 0) / values.length;
const spread = (values) => Math.max(...values) - Math.min(...values);
const isShown = ({ at, length }, time) => time >= at && time < at + length;

async function assertMatchesPreview(item, sections) {
  const times = sections
    ? null
    : Array.from({ length: 60 }, (_value, frame) => getFrameTime([{ start: 0, end: 2, at: 0, speed: 1 }], (frame + 0.5) / RATE, () => RATE, RATE));
  for (const [name, side, length, spots] of [["across", "left", 640, [[0, 180], [638, 180]]], ["down", "top", 360, [[320, 0], [320, 358]]]]) {
    const outputPath = await render(name, [item]);
    for (const [x, y] of spots) {
      const saved = (await readFrames(outputPath, x, y)).map(average);
      assert.equal(saved.length, 60);
      saved.forEach((luma, frame) => {
        const view = isShown(item, times[frame]) ? getView(item, times[frame] - item.at) : { left: 0, top: 0, size: 1 };
        const place = view[side] + (((side === "left" ? x : y) + 1) / length) * view.size;
        const expected = (place * 200 * 255) / 219;
        assert.ok(Math.abs(luma - expected) < 3.5, `${item.effect} ${item.move ?? ""} ${name} at ${x},${y}, frame ${frame}: ${luma} instead of ${expected}`);
      });
    }
  }
}

test("zooms and shakes move the saved picture exactly like the preview", async () => {
  const zoom = { effect: "zoom", at: 0.5, length: 1, x: 0.7, y: 0.4, size: 0.5 };
  await Promise.all([
    assertMatchesPreview({ ...zoom, move: "smooth" }),
    assertMatchesPreview({ ...zoom, move: "instant", x: 1, y: 0, size: 0.2 }),
    assertMatchesPreview({ ...zoom, move: "slow", length: 1.2 }),
    assertMatchesPreview({ effect: "shake", at: 0.42, length: 0.71, strength: 100 }),
  ]);
});

test("a zoom starts at the whole picture, ends there, and never leaves the picture", () => {
  const zoom = { effect: "zoom", x: 0.9, y: 0.1, size: 0.4, length: 2, move: "smooth" };
  assert.deepEqual([getView(zoom, 0), getView(zoom, 2)], [{ left: 0, top: 0, size: 1 }, { left: 0, top: 0, size: 1 }]);
  assert.deepEqual(getEffectBox(zoom), { left: 0.6, top: 0, width: 0.4, height: 0.4 });
  for (let time = 0; time < 2; time += 0.01) {
    for (const { left, top, size } of [getView(zoom, time), getView({ effect: "shake", strength: 100 }, time)]) {
      assert.ok(Math.min(left, top) >= -1e-9 && Math.max(left, top) + size <= 1 + 1e-9);
    }
  }
});

test("a blur only covers its box, for exactly its frames", async () => {
  const item = { effect: "blur", at: 0.5, length: 0.5, x: 0.5, y: 0.5, width: 0.25, height: 0.5, strength: 40 };
  const box = getPixelArea(getEffectBox(item), FRAME);
  assert.deepEqual(box, { left: 240, top: 90, width: 160, height: 180 });
  for (const look of ["blur", "pixels"]) {
    const outputPath = await render("stripes", [{ ...item, look }]);
    const [inside, corner, beside] = await Promise.all([
      readFrames(outputPath, 300, 180, 32, 4),
      readFrames(outputPath, box.left + 2, box.top + 2, 32, 4),
      readFrames(outputPath, box.left - 40, 180, 32, 4),
    ]);
    const getBlurred = (frames) => frames.map((values, index) => (spread(values) < 60 ? index : null)).filter((index) => index !== null);
    const expected = Array.from({ length: 15 }, (_value, index) => 15 + index);
    assert.deepEqual([getBlurred(inside), getBlurred(corner), getBlurred(beside)], [expected, expected, []], look);
  }
});

test("a blur at the picture's edge stays inside it, also in vertical video", async () => {
  const item = { effect: "blur", at: 0, length: 2, x: 0, y: 1, width: 0.5, height: 0.5, strength: 60, look: "blur" };
  assert.deepEqual(getPixelArea(getEffectBox(item), FRAME), { left: 0, top: 180, width: 320, height: 180 });
  const outputPath = await render("stripes", [item, { ...item, look: "pixels", x: 1 }], { vertical: true });
  const [left, right] = await Promise.all([readFrames(outputPath, 8, 340, 32, 4), readFrames(outputPath, 130, 340, 24, 4)]);
  assert.equal(left.length, 60);
  assert.ok([...left, ...right].every((values) => spread(values) < 60));
});

test("a flash fades from white and black and white takes the color out, only while they're on", async () => {
  const flash = await render("red", [{ effect: "flash", at: 1, length: 0.5 }]);
  const blues = (await readFrames(flash, 320, 180, 2, 2, "rgb24")).map(([, , blue]) => blue);
  assert.ok(blues.slice(0, 30).every((blue) => blue < 20) && blues.slice(45).every((blue) => blue < 20));
  assert.ok(blues[30] > 230 && blues[44] < 50);
  assert.ok(blues.slice(30, 44).every((blue, index) => blue > blues[31 + index]));

  const trimmed = await render("red", [{ effect: "flash", at: 0.75, length: 0.5 }, { effect: "flash", at: 1.75, length: 0.5 }], { sections: [{ start: 1, end: 2, at: 1 }] });
  const kept = (await readFrames(trimmed, 320, 180, 2, 2, "rgb24")).map(([, , blue]) => blue);
  assert.equal(kept.length, 30);
  [0, 7, 23, 29].forEach((frame) => {
    const white = 255 * (1 - (((frame + 0.5) / RATE + 0.25) % 1) / 0.5);
    assert.ok(Math.abs(kept[frame] - white) < 8, `trimmed flash, frame ${frame}: ${kept[frame]} instead of ${white}`);
  });

  const gray = await render("red", [{ effect: "gray", at: 1, length: 0.5 }]);
  const spreads = (await readFrames(gray, 320, 180, 2, 2, "rgb24")).map(([red, green]) => red - green);
  assert.ok(spreads.every((value, index) => (index >= 30 && index < 45 ? Math.abs(value) < 6 : value > 200)));
});

test("effects work together, over cuts, speeds, gaps and layers", async () => {
  const sections = [{ start: 0, end: 0.5, at: 0, speed: 0.5 }, { start: 1, end: 2, at: 1.5, speed: 2 }];
  const effects = [
    { effect: "flash", at: 0.9, length: 0.3 },
    { effect: "gray", at: 0, length: 2 },
    { effect: "zoom", at: 0, length: 2, x: 0.5, y: 0.5, size: 0.5, move: "instant" },
    { effect: "shake", at: 0.5, length: 1, strength: 50 },
    { effect: "blur", at: 0, length: 2, x: 0.5, y: 0.5, width: 1, height: 1, strength: 50, look: "blur" },
    { effect: "zoom", at: 5, length: 2, x: 0.5, y: 0.5, size: 0.5, move: "instant" },
  ];
  const outputPath = await render("stripes", effects, { sections });
  const frames = await readFrames(outputPath, 300, 180, 32, 4);
  assert.equal(frames.length, 60);
  const levels = frames.map(average);
  assert.ok(frames.every((values) => spread(values) < 60));
  assert.ok(levels.slice(27, 35).every((level, index) => level > levels[28 + index]) && levels[27] > 230);
  assert.ok(levels[26] < 150 && levels[36] < 10 && levels[50] > 90);
});

test("new effects start at the playhead with their own length, and only the ones in the clip are saved", () => {
  const add = (texts, effect, time) => addText(texts, "effect", time, 0, 20, { effect });
  const texts = add(add(add([], "zoom", 5), "flash", 19.9), "shake", 1);
  assert.deepEqual(texts.map(({ name, at, length }) => [name, at, length]), [["Zoom in", 5, 2], ["Flash", 19.6, 0.4], ["Shake", 1, 0.6]]);
  const saved = getSavedEffects([...texts, { kind: "text", text: "hi", at: 5, length: 1 }], [{ start: 4, end: 20, at: 4 }]);
  assert.deepEqual(saved.map(({ effect }) => effect), ["zoom", "flash"]);
  assert.ok(areEffectsValid(saved));
  assert.deepEqual(getShownTexts(texts, [{ start: 0, end: 20, at: 0 }]), []);
  assert.deepEqual(getTextRows(texts).map((row) => row.length), [3]);
  const under = getVisibleTexts([{ kind: "text", at: 5, length: 1 }, { kind: "image", at: 5, length: 1 }, texts[0]], 5.5);
  assert.deepEqual(under.map(({ kind }) => kind), ["effect", "image", "text"]);
});

test("the preview places the picture like the saved video", () => {
  const video = { videoWidth: 1920, videoHeight: 1080 };
  assert.deepEqual(placePicture(video, { width: 1920, height: 1080 }, 0.5, false), { left: 0, top: 0, width: 1, height: 1 });
  const vertical = placePicture(video, { width: 540, height: 960 }, 1, true);
  assert.ok(Math.abs(vertical.left + vertical.width - 1) < 1e-9 && vertical.height === 1 && vertical.width > 3);
  const smaller = placePicture({ videoWidth: 1024, videoHeight: 768 }, { width: 1920, height: 1080 }, 0.5, false);
  assert.deepEqual([smaller.left, smaller.top, smaller.width, smaller.height], [0.125, 0, 0.75, 1]);
});

test("only takes effects that make sense", () => {
  const zoom = { effect: "zoom", at: 1, length: 1, x: 0.5, y: 0.5, size: 0.5, move: "smooth" };
  assert.ok(areEffectsValid([]) && areEffectsValid([zoom, { effect: "flash", at: 0, length: 0.1 }]));
  for (const wrong of [null, { ...zoom, effect: "spin" }, { ...zoom, length: 0 }, { ...zoom, size: "0.5" }, { ...zoom, size: 0 }, { ...zoom, x: 2 }, { effect: "shake", at: 0, length: 1, strength: 101 }]) {
    assert.equal(areEffectsValid([wrong]), false);
  }
});

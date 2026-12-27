import test from "node:test";
import assert from "node:assert/strict";
import { areLayersValid } from "../electron/utils/clipSections.js";
import { getImageExtension } from "../electron/utils/mime.js";
import { getFrameSeconds, getImageSpans, locateFrame } from "../src/lib/images.js";
import { addText, changeText, getShownTexts, getTextBox, getTextRange, getTextRows, getTextSpans, getVisibleTexts } from "../src/lib/texts.js";

const GIF = [{ end: 0.1 }, { end: 0.3 }, { end: 0.4 }];
const STILL = [{ end: Infinity }];
const image = (at, length, more = {}) => ({ kind: "image", src: "clipx://image?path=a.png", name: "a.png", ratio: 2, x: 0.5, y: 0.5, size: 0.5, at, length, ...more });
const text = (at, length = 3) => ({ kind: "text", text: "Hi", at, length });
const round = (spans) => spans.map(({ length, frame }) => [Number(length.toFixed(4)), frame]);

test("a GIF loops, and one without real timing plays at 10 frames a second", () => {
  assert.deepEqual([0, 0.05, 0.1, 0.25, 0.3, 0.4, 0.55, 4.05].map((time) => locateFrame(GIF, time).index), [0, 0, 1, 1, 2, 0, 1, 0]);
  assert.equal(locateFrame(STILL, 500).index, 0);
  assert.deepEqual([null, 0, 10_000, 20_000, 100_000].map(getFrameSeconds), [0.1, 0.1, 0.1, 0.02, 0.1]);
});

test("the export shows a GIF's frames only while it's on screen", () => {
  assert.deepEqual(round(getImageSpans(image(2, 0.65), GIF, 0, 10)), [[2, null], [0.1, 0], [0.2, 1], [0.1, 2], [0.1, 0], [0.15, 1], [1, null]]);
  assert.deepEqual(round(getImageSpans(image(2, 5), STILL, 0, 10)), [[2, null], [5, 0], [1, null]]);
  assert.deepEqual(round(getImageSpans(image(2, 5), STILL, 4, 6)), [[2, 0], [1, null]]);
  assert.deepEqual(round(getImageSpans(image(2, 5), GIF, 2.15, 2.35)), [[0.15, 1], [0.05, 2], [1, null]]);

  const long = getImageSpans(image(0, 600), GIF, 0, 600);
  assert.equal(long.length, 4501);
  assert.ok(Math.abs(long.reduce((total, { length }) => total + length, 0) - 601) < 0.001);
  assert.ok(long.every(({ length }) => length > 0.09));
});

test("images overlap freely, sit behind text and get their own rows", () => {
  const added = addText([text(0), image(0, 3)], "image", 1, 0, 60, { src: "b", name: "b.gif", ratio: 1 });
  assert.deepEqual([added[2].at, added[2].length, added[2].name, added[2].size], [1, 3, "b.gif", 0.5]);
  assert.deepEqual(getTextRows(added).map((row) => row.map(({ index }) => index)), [[0], [1], [2]]);
  assert.deepEqual(getVisibleTexts(added, 1.5).map(({ kind }) => kind), ["image", "image", "text"]);
  assert.deepEqual(getTextRange(added, 2, "start", 60, 0.2), [0, 3.8]);
  assert.deepEqual(changeText(added, 1, { size: 1 }).map(({ size }) => size), [undefined, 1, 0.5]);
});

test("an image keeps its shape in both video shapes", () => {
  const close = (box, expected) => Object.entries(expected).forEach(([side, value]) => assert.ok(Math.abs(box[side] - value) < 0.0001, `${side} is ${box[side]}`));
  close(getTextBox(image(0, 1), { width: 1920, height: 1080 }), { left: 0.359375, top: 0.375, width: 0.28125, height: 0.25 });
  close(getTextBox(image(0, 1), { width: 540, height: 960 }), { left: 0.25, width: 0.5, height: 0.140625 });
  close(getTextBox(image(0, 1, { ratio: 0.5, x: 0 }), { width: 1000, height: 1000 }), { left: -0.125, top: 0.25, width: 0.25, height: 0.5 });
});

test("only what's inside the clip needs drawing, and images aren't in the text's pictures", () => {
  const sections = [{ start: 10, end: 20, at: 10 }];
  const texts = [image(0, 5), image(18, 5), text(12), { ...text(12), text: " " }];
  assert.deepEqual(getShownTexts(texts, sections), [texts[1], texts[2]]);
  assert.deepEqual(getShownTexts([image(5, 5)], sections), []);
  assert.deepEqual(getShownTexts(texts, []), []);
  assert.deepEqual(getTextSpans([image(12, 3)], sections), []);
});

test("image files are recognized by their content", () => {
  const read = (start) => getImageExtension(new Uint8Array(Buffer.from(start, "latin1")));
  assert.deepEqual(
    ["\x89PNG\r\n\x1a\n", "\xff\xd8\xff\xe0", "GIF89a", "RIFF\x00\x00\x00\x00WEBPVP8 ", "RIFF\x00\x00\x00\x00WAVEfmt ", "<svg>", ""].map(read),
    [".png", ".jpg", ".gif", ".webp", null, null, null],
  );
});

test("layers with missing pictures or times are refused", () => {
  const layer = { left: 0, top: 2, pngs: [new Uint8Array(1)], spans: [{ length: 1, png: 0 }] };
  assert.equal(areLayersValid([]), true);
  assert.equal(areLayersValid([layer]), true);
  for (const broken of [{ left: "0" }, { pngs: ["a.png"] }, { spans: [] }, { spans: [{ length: 0, png: 0 }] }, { spans: [{ length: 1, png: 1 }] }]) {
    assert.equal(areLayersValid([{ ...layer, ...broken }]), false, JSON.stringify(broken));
  }
  assert.equal(areLayersValid(null), false);
});

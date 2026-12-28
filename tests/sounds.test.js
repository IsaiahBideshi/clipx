import { test } from "node:test";
import assert from "node:assert/strict";
import { areSoundsValid, getSoundExtension } from "../electron/utils/clipSounds.js";
import { deleteSection, resolveSections, setSectionSpeed, moveSection } from "../src/lib/sections.js";
import { getPeaks, getSavedSounds, getSoundTracks } from "../src/lib/sounds.js";
import { addText, changeParts, deletePart, getShownTexts, getTextRange, getTextRows, getVisibleTexts } from "../src/lib/texts.js";

const file = (duration) => ({ src: "clipx://video?path=C%3A%5Csounds%5Cboom%201.mp3", name: "boom", duration });
const add = (time, duration, end = 60) => addText([], "sound", time, 0, end, file(duration))[0];
const PARTS = [{ start: 0, end: 10, screen: null, moved: 0 }, { start: 10, end: 20, screen: null, moved: 0 }];

test("a new sound starts at the playhead at its full length, and ends with the clip", () => {
  assert.deepEqual([add(5, 2).at, add(5, 2).length], [5, 2]);
  assert.deepEqual([add(59, 30).at, add(59, 30).length], [59, 1]);
  assert.deepEqual([add(59.95, 2).at, add(59.95, 2).length], [58, 2]);
  assert.deepEqual([add(5, 2).music, add(5, 90).music], [false, true]);
});

test("a sound can't be trimmed past its own start or end", () => {
  const item = { ...add(10, 4), at: 11, from: 1, length: 2 };
  assert.deepEqual(getTextRange([item], 0, "start", 60, 0.1), [10, 12.9]);
  assert.deepEqual(getTextRange([item], 0, "end", 60, 0.1), [11.1, 14]);
  assert.deepEqual(getTextRange([item], 0, "end", 12, 0.1), [11.1, 12]);
  const short = add(10, 0.125);
  assert.deepEqual(getTextRange([short], 0, "start", 60, 0.5), [10, 10]);
  assert.deepEqual(getTextRange([short], 0, "end", 60, 0.5), [10.125, 10.125]);
});

test("effects follow their part without stretching, music stays where it is", () => {
  const texts = [add(12, 4), add(12, 40)];
  const slower = changeParts({ sections: PARTS, texts }, setSectionSpeed(PARTS, 0, 0.5, 20), 20);
  assert.deepEqual(slower.texts.map(({ at, length }) => [at, length]), [[22, 4], [12, 40]]);
  const slowed = changeParts({ sections: PARTS, texts }, setSectionSpeed(PARTS, 1, 0.5, 20), 20);
  assert.deepEqual(slowed.texts.map(({ at, length }) => [at, length]), [[14, 4], [12, 40]]);
  const moved = changeParts({ sections: PARTS, texts }, moveSection(PARTS, 1, 15), 20);
  assert.deepEqual(moved.texts.map(({ at }) => at), [17, 12]);
});

test("deleting a part deletes the effects that start on it", () => {
  const texts = [add(8, 4), add(12, 4), add(2, 40)];
  const second = deletePart({ sections: PARTS, texts }, deleteSection(PARTS, 1, 20), 1, 20);
  assert.deepEqual(second.texts.map(({ at, length }) => [at, length]), [[8, 4], [2, 40]]);
  const first = deletePart({ sections: PARTS, texts }, deleteSection(PARTS, 0, 20), 0, 20);
  assert.deepEqual(first.texts.map(({ at, length }) => [at - resolveSections(first.sections, 20)[0].at, length]), [[2, 4], [2 - resolveSections(first.sections, 20)[0].at, 40]]);
});

test("sounds aren't drawn over the video and have their own timeline rows", () => {
  const texts = [add(1, 4), add(3, 4), add(6, 1)];
  assert.deepEqual(getVisibleTexts(texts, 2), []);
  assert.deepEqual(getShownTexts(texts, [{ start: 0, end: 20, at: 0 }]), []);
  assert.deepEqual(getTextRows(texts), []);
  assert.deepEqual(getTextRows(texts, ["sound"]).map((row) => row.map(({ index }) => index)), [[0, 2], [1]]);
});

test("a save gets the sounds inside the clip with both of their volumes", () => {
  const texts = [{ ...add(1, 4), volume: 50 }, add(12, 4), add(30, 4), add(3, 40), { ...add(4, 1), volume: 0 }];
  const levels = { effects: { volume: 150, muted: false }, music: { volume: 100, muted: true } };
  const saved = getSavedSounds(texts, [{ start: 2, end: 14, at: 2 }], levels);
  assert.deepEqual(saved.map(({ at, gain }) => [at, gain]), [[1, 0.75], [12, 1.5]]);
  assert.equal(saved[0].path, "C:\\sounds\\boom 1.mp3");
  assert.ok(areSoundsValid(saved));
  assert.deepEqual(getSoundTracks(texts).map(({ index }) => index), ["effects", "music"]);
  assert.deepEqual(getSoundTracks([{ kind: "text" }]), []);
});

test("only takes sound files and sounds that make sense", () => {
  assert.deepEqual(["Vine Boom.MP3", "a.b.flac", "clip.mp4", "mp3", undefined].map(getSoundExtension), [".mp3", ".flac", null, null, null]);
  const sound = { path: "boom.mp3", at: 0, from: 0, length: 1, gain: 1, fadeIn: 0, fadeOut: 0 };
  assert.ok(areSoundsValid([]) && areSoundsValid([sound]));
  for (const wrong of [null, { ...sound, length: 0 }, { ...sound, gain: 9 }, { ...sound, at: -1 }, { ...sound, fadeIn: "1" }, { ...sound, path: 1 }]) {
    assert.equal(areSoundsValid([wrong]), false);
  }
});

test("a waveform keeps the loudest moment of each stretch from both channels", () => {
  assert.deepEqual(getPeaks([Float32Array.of(0, 0.5, 0, 0), Float32Array.of(0, 0, -0.25, 2)], 2), [0.5, 1]);
});

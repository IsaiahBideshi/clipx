import test from "node:test";
import assert from "node:assert/strict";
import { areValidSections, getFrameSize, joinSections, needsEncoding } from "../electron/utils/clipSections.js";
import {
  addClips,
  changeSection,
  closeGap,
  deleteSection,
  getTrimRange,
  leaveOutParts,
  locateTime,
  moveSection,
  placeSection,
  resolveSections,
  setSectionSpeed,
  snapSection,
  splitSection,
  toFileSections,
  trimSection,
} from "../src/lib/sections.js";

const DURATION = 60;
const whole = [{ start: 0, end: null, screen: null, moved: 0 }];
const split = splitSection(splitSection(whole, 20, DURATION), 30, DURATION);
const spots = (sections) => resolveSections(sections, DURATION).map(({ start, end, at }) => [start, end, at]);

test("splitting changes nothing about where the parts are", () => {
  assert.deepEqual(spots(split), [[0, 20, 0], [20, 30, 20], [30, 60, 30]]);
  assert.equal(split[2].end, null);
  assert.equal(splitSection(whole, 0.1, DURATION), whole);
  assert.equal(splitSection(whole, 59.9, DURATION), whole);
  assert.equal(splitSection(split, 20, DURATION), split);

  const moved = moveSection(split, 1, 70);
  assert.deepEqual(spots(splitSection(moved, 75, DURATION)), [[0, 20, 0], [30, 60, 30], [20, 25, 70], [25, 30, 75]]);
  assert.equal(splitSection(moved, 25, DURATION), moved);
});

test("a time is found in a part or in the gap before one", () => {
  const parts = resolveSections(moveSection(split, 1, 70), DURATION);
  assert.deepEqual(locateTime(parts, 5), { position: 0, gap: false, source: 5 });
  assert.deepEqual(locateTime(parts, 25), { position: 1, gap: true, source: 30 });
  assert.deepEqual(locateTime(parts, 40), { position: 1, gap: false, source: 40 });
  assert.deepEqual(locateTime(parts, 72), { position: 2, gap: false, source: 22 });
  assert.deepEqual(locateTime(parts, 99), { position: 2, gap: false, source: 30 });
  assert.equal(locateTime([{ start: 0, end: 5, at: 0 }, { start: 5, end: 9, at: 5.0000001 }], 5).gap, false);
});

test("trimming a part's end brings the parts joined to it along", () => {
  const shorter = trimSection(split, 0, "end", 15, DURATION);
  assert.deepEqual(spots(shorter), [[0, 15, 0], [20, 30, 15], [30, 60, 25]]);
  assert.deepEqual(spots(trimSection(shorter, 0, "end", 20, DURATION)), spots(split));
  assert.equal(joinSections(spots(trimSection(shorter, 0, "end", 20, DURATION)).map(([start, end, at]) => ({ start, end, at }))).length, 1);

  const spaced = moveSection(split, 2, 35);
  assert.deepEqual(spots(trimSection(spaced, 0, "end", 15, DURATION)), [[0, 15, 0], [20, 30, 15], [30, 60, 35]]);
  assert.deepEqual(spots(trimSection(spaced, 1, "end", 25, DURATION)), [[0, 20, 0], [20, 25, 20], [30, 60, 35]]);
});

test("a joined part can be pulled back out until its neighbour's footage starts or a gap closes", () => {
  const range = (sections, position) => getTrimRange(resolveSections(sections, DURATION), position, "end");
  assert.deepEqual(range(split, 0), [0.2, 20]);
  assert.deepEqual(range(trimSection(split, 0, "end", 15, DURATION), 0), [0.2, 20]);
  assert.deepEqual(range(deleteSection(split, 1, DURATION), 0), [0.2, 30]);

  const reordered = [{ start: 30, end: 40, moved: -30 }, { start: 0, end: 10, moved: 10 }, { start: 50, end: 55, moved: -26 }];
  assert.deepEqual(range(reordered, 0), [0.2, 14]);
});

test("trimming a part's start leaves the others where they are", () => {
  assert.deepEqual(spots(trimSection(moveSection(split, 1, 70), 1, "start", 72, DURATION)), [[0, 20, 0], [30, 60, 30], [22, 30, 72]]);
  assert.equal(trimSection(trimSection(whole, 0, "end", 50, DURATION), 0, "end", 60, DURATION)[0].end, null);
});

test("an edge stops at the next part and at the end of the recording", () => {
  const parts = resolveSections(trimSection(split, 1, "end", 25, DURATION), DURATION);
  assert.deepEqual(getTrimRange(parts, 1, "end"), [20.2, 30]);
  assert.deepEqual(getTrimRange(parts, 1, "start"), [20, 24.8]);
  assert.deepEqual(getTrimRange(resolveSections(moveSection(split, 2, 100), DURATION), 2, "start"), [70, 129.8]);
  assert.deepEqual(getTrimRange(resolveSections(moveSection(split, 2, 100), DURATION), 2, "end"), [100.2, 130]);
  assert.deepEqual(getTrimRange(resolveSections(whole, 2), 0, "start", 3), [0, 0]);
});

test("a dragged part takes the nearest place it fits", () => {
  const others = [{ start: 0, end: 20, at: 0 }, { start: 30, end: 40, at: 30 }];
  assert.equal(placeSection(others, 5, 22), 22);
  assert.equal(placeSection(others, 5, 28), 25);
  assert.equal(placeSection(others, 10, 24), 20);
  assert.equal(placeSection(others, 15, 24), 40);
  assert.equal(placeSection(others, 5, 90), 90);
  assert.equal(placeSection([{ start: 0, end: 5, at: 10 }], 5, -3), 0);
});

test("a dragged part snaps by either end", () => {
  assert.equal(snapSection(20.4, 10, [20], 0.5), 20);
  assert.equal(snapSection(20.4, 10, [31], 0.8), 21);
  assert.equal(snapSection(20.4, 10, [25], 0.5), 20.4);
});

test("deleting a part closes up the rest and keeps other gaps", () => {
  assert.deepEqual(spots(deleteSection(split, 1, DURATION)), [[0, 20, 0], [30, 60, 20]]);
  assert.deepEqual(spots(deleteSection(split, 0, DURATION)), [[20, 30, 20], [30, 60, 30]]);
  assert.deepEqual(spots(deleteSection(split, 2, DURATION)), [[0, 20, 0], [20, 30, 20]]);

  const spaced = moveSection(split, 2, 35);
  assert.deepEqual(spots(deleteSection(spaced, 1, DURATION)), [[0, 20, 0], [30, 60, 25]]);
  assert.deepEqual(deleteSection(moveSection(splitSection(whole, 20, DURATION), 1, 50), 0, DURATION), [{ start: 20, end: null, screen: null, moved: 0 }]);
  assert.equal(deleteSection(whole, 0, DURATION), whole);
});

test("closing a gap moves everything after it", () => {
  const spaced = moveSection(moveSection(split, 2, 45), 1, 25);
  assert.deepEqual(spots(closeGap(spaced, 22, DURATION)), [[0, 20, 0], [20, 30, 20], [30, 60, 40]]);
  assert.equal(closeGap(spaced, 5, DURATION), spaced);
});

test("a screen that starts late leaves out what it didn't record", () => {
  const inFile = (sections, offset) => toFileSections(resolveSections(sections, DURATION).map((part) => ({ ...part, offset }))).map(({ start, end, at }) => ({ start, end, at }));
  assert.deepEqual(inFile(split, 2), [{ start: 0, end: 18, at: 2 }, { start: 18, end: 28, at: 20 }, { start: 28, end: 58, at: 30 }]);
  assert.deepEqual(inFile(split, 25), [{ start: 0, end: 5, at: 25 }, { start: 5, end: 35, at: 30 }]);
  assert.deepEqual(inFile(setSectionSpeed(split, 0, 2, DURATION), 2)[0], { start: 0, end: 18, at: 1 });
});

test("drafts from before parts could move still open", () => {
  assert.deepEqual(resolveSections([{ start: 5, end: null, screen: null }], DURATION), [
    { index: 0, start: 5, end: 60, at: 5, clip: null, duration: 60, screen: null, speed: 1, muted: false, crop: 0.5 },
  ]);
});

test("a sped up part gets shorter and pulls the later ones along", () => {
  const fast = setSectionSpeed(split, 1, 2, DURATION);
  assert.deepEqual(spots(fast), [[0, 20, 0], [20, 30, 20], [30, 60, 25]]);
  assert.deepEqual(spots(setSectionSpeed(fast, 1, 0.5, DURATION)), [[0, 20, 0], [20, 30, 20], [30, 60, 40]]);

  const parts = resolveSections(fast, DURATION);
  assert.deepEqual(locateTime(parts, 23), { position: 1, gap: false, source: 26 });
  assert.deepEqual(locateTime(parts, 25), { position: 2, gap: false, source: 30 });
  assert.deepEqual(getTrimRange(parts, 1, "end"), [20.2, 25]);
  assert.deepEqual(getTrimRange(parts, 0, "end"), [0.2, 20]);
  assert.deepEqual(getTrimRange(resolveSections(moveSection(fast, 2, 50), DURATION), 1, "end"), [20.2, 40]);
  assert.deepEqual(spots(trimSection(fast, 1, "start", 22, DURATION)), [[0, 20, 0], [24, 30, 22], [30, 60, 25]]);
  assert.deepEqual(spots(splitSection(fast, 23, DURATION)), [[0, 20, 0], [20, 26, 20], [26, 30, 23], [30, 60, 25]]);
  assert.deepEqual(spots(deleteSection(fast, 1, DURATION)), [[0, 20, 0], [30, 60, 20]]);
});

test("a whole clip can be sped up, trimmed and split", () => {
  const fast = setSectionSpeed(whole, 0, 2, DURATION);
  assert.deepEqual(spots(fast), [[0, 60, 0]]);
  assert.deepEqual(getTrimRange(resolveSections(fast, DURATION), 0, "end"), [0.2, 30]);
  assert.deepEqual(spots(trimSection(fast, 0, "start", 5, DURATION)), [[10, 60, 5]]);
  assert.deepEqual(spots(splitSection(trimSection(fast, 0, "start", 5, DURATION), 10, DURATION)), [[10, 20, 5], [20, 60, 10]]);
  assert.deepEqual(spots(deleteSection(splitSection(fast, 10, DURATION), 0, DURATION)), [[20, 60, 10]]);
});

test("each part keeps its own screen, speed and sound", () => {
  const changed = changeSection(split, 1, { screen: "Screen 2.mp4", muted: true });
  assert.deepEqual(resolveSections(splitSection(changed, 25, DURATION), DURATION).map(({ screen, muted }) => [screen, muted]), [
    [null, false],
    ["Screen 2.mp4", true],
    ["Screen 2.mp4", true],
    [null, false],
  ]);
});

test("added clips go after the last part, with their own length and room to trim", () => {
  const cut = setSectionSpeed([{ start: 10, end: 30, screen: null, moved: 0 }], 0, 2, DURATION);
  const merged = addClips(cut, [{ path: "B", duration: 8 }, { path: "C", duration: 90 }], DURATION);
  assert.deepEqual(spots(merged), [[10, 30, 5], [0, 8, 15], [0, 90, 23]]);
  assert.deepEqual(resolveSections(merged, DURATION).map(({ clip, duration }) => [clip, duration]), [[null, 60], ["B", 8], ["C", 90]]);

  const parts = resolveSections(merged, DURATION);
  assert.deepEqual(getTrimRange(parts, 1, "end"), [15.2, 23]);
  assert.deepEqual(getTrimRange(parts, 2, "end"), [23.2, 113]);
  const shorter = trimSection(merged, 1, "end", 18, DURATION);
  assert.deepEqual(spots(shorter), [[10, 30, 5], [0, 3, 15], [0, 90, 18]]);
  assert.deepEqual(getTrimRange(resolveSections(shorter, DURATION), 1, "end"), [15.2, 23]);
  assert.equal(trimSection(shorter, 1, "end", 23, DURATION)[1].end, null);
  assert.deepEqual(splitSection(merged, 63, DURATION).map(({ clip }) => clip), [undefined, "B", "C", "C"]);
  assert.deepEqual(spots(deleteSection(deleteSection(merged, 0, DURATION), 0, DURATION)), [[0, 90, 0]]);
});

test("clips dropped on the timeline go to the nearest place they fit", () => {
  const gap = moveSection(splitSection(whole, 20, DURATION), 1, 50);
  const B = { path: "B", duration: 10, screen: "B2" };
  assert.deepEqual(spots(addClips(gap, [B], DURATION, 35)), [[0, 20, 0], [0, 10, 35], [20, 60, 50]]);
  assert.deepEqual(spots(addClips(gap, [B, B, B, B], DURATION, 5)), [[0, 20, 0], [0, 10, 20], [0, 10, 30], [0, 10, 40], [20, 60, 50], [0, 10, 90]]);
  assert.deepEqual(spots(addClips(gap, [B], DURATION, 500)), [[0, 20, 0], [20, 60, 50], [0, 10, 90]]);
  assert.deepEqual(spots(addClips(whole, [B], DURATION, 10)), [[0, 60, 0], [0, 10, 60]]);
  assert.equal(addClips(whole, [B], DURATION)[1].screen, "B2");
});

test("missing parts stay on the timeline as gaps, also at either end", () => {
  const parts = resolveSections(split, DURATION);
  const leaveOut = (...missing) => leaveOutParts(parts, ({ index }) => missing.includes(index));
  const isGap = (list, ...times) => times.map((time) => locateTime(list, time).gap);

  const ends = leaveOut(0, 2);
  assert.deepEqual([ends[0].at, ends[ends.length - 1].at], [0, 60]);
  assert.deepEqual(isGap(ends, 0, 10, 20, 29, 31, 59.9), [true, true, false, false, true, true]);
  assert.deepEqual(isGap(leaveOut(1), 10, 25, 40), [false, true, false]);
  assert.deepEqual(leaveOut(), parts);
  assert.deepEqual(leaveOut(0, 1, 2), []);
});

test("only parts that follow each other in the recording are saved as one", () => {
  const join = (sections) => joinSections(sections).map(({ start, end, at, gap }) => ({ start, end, at, gap }));
  assert.deepEqual(join([{ start: 1, end: 2, at: 1 }, { start: 2, end: 3, at: 2 }, { start: 4, end: 5, at: 3 }]), [
    { start: 1, end: 3, at: 1, gap: 0 },
    { start: 4, end: 5, at: 3, gap: 0 },
  ]);
  for (const change of [{ screen: { path: "Screen 2.mp4", shift: 0 } }, { muted: true }, { crop: 0.2 }]) {
    assert.equal(joinSections([{ start: 1, end: 2, at: 1 }, { start: 2, end: 3, at: 2, ...change }]).length, 2);
  }
  assert.deepEqual(join([{ start: 0, end: 4, at: 0, speed: 2 }, { start: 4, end: 6, at: 2, speed: 2 }]), [{ start: 0, end: 6, at: 0, gap: 0 }]);
  assert.deepEqual(joinSections([{ start: 1, end: 2, at: 1 }, { start: 2, end: 3, at: 4 }]).map(({ gap }) => gap), [2, 0]);
});

test("only trims, a screen for the whole clip and muting it all are copied", () => {
  const trim = { start: 1, end: 5, at: 1 };
  assert.equal(needsEncoding([trim]), false);
  assert.equal(needsEncoding([{ ...trim, screen: { path: "Screen 2.mp4", shift: 0 }, muted: true }]), false);
  assert.equal(needsEncoding([{ ...trim, speed: 2, at: 0.5 }]), true);
  assert.equal(needsEncoding([trim], true), true);
  assert.equal(needsEncoding([trim, { start: 5, end: 6, at: 5, muted: true }]), true);
});

test("the saved size fits the largest screen, or is cut out of it at 9:16", () => {
  const screens = [{ width: 1920, height: 1080 }, { width: 2560, height: 1440 }];
  assert.deepEqual(getFrameSize(screens), { width: 2560, height: 1440 });
  assert.deepEqual(getFrameSize(screens, true), { width: 810, height: 1440 });
  assert.deepEqual(getFrameSize([{ width: 1920, height: 1080 }], true), { width: 606, height: 1080 });
  assert.deepEqual(getFrameSize([{ width: 1080, height: 2400 }], true), { width: 1080, height: 1920 });
});

test("saving refuses missing, empty, negative and overlapping parts", () => {
  assert.equal(areValidSections([{ start: 1, end: 2, at: 1 }, { start: 2, end: 3, at: 2 }]), true);
  assert.equal(areValidSections([{ start: 5, end: 8, at: 0 }, { start: 1, end: 3, at: 10 }]), true);
  for (const bad of [
    undefined,
    [],
    [{ start: 1, end: 2 }],
    [{ start: -1, end: 2, at: 0 }],
    [{ start: 2, end: 2, at: 0 }],
    [{ start: 0, end: NaN, at: 0 }],
    [{ start: 0, end: 3, at: 0 }, { start: 5, end: 6, at: 2 }],
    [{ start: 0, end: 3, at: 0, speed: 0.5 }, { start: 5, end: 6, at: 3 }],
    [{ start: 0, end: 3, at: 0, speed: 0 }],
    [{ start: 0, end: 3, at: 0, speed: "2,drawtext" }],
    [{ start: 0, end: 3, at: 0, crop: 2 }],
  ]) {
    assert.equal(areValidSections(bad), false);
  }
});

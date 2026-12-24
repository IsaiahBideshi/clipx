import test from "node:test";
import assert from "node:assert/strict";
import { areValidSections, joinSections } from "../electron/utils/clipSections.js";
import {
  closeGap,
  deleteSection,
  getTrimRange,
  locateTime,
  moveSection,
  placeSection,
  resolveSections,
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

test("trimming a part leaves the others where they are", () => {
  assert.deepEqual(spots(trimSection(split, 0, "end", 15, DURATION)), [[0, 15, 0], [20, 30, 20], [30, 60, 30]]);
  assert.deepEqual(spots(trimSection(moveSection(split, 1, 70), 1, "start", 72, DURATION)), [[0, 20, 0], [30, 60, 30], [22, 30, 72]]);
  assert.equal(trimSection(trimSection(whole, 0, "end", 50, DURATION), 0, "end", 60, DURATION)[0].end, null);
});

test("an edge stops at the next part and at the end of the recording", () => {
  const parts = resolveSections(trimSection(split, 1, "end", 25, DURATION), DURATION);
  assert.deepEqual(getTrimRange(parts, 1, "end", DURATION), [20.2, 30]);
  assert.deepEqual(getTrimRange(parts, 1, "start", DURATION), [20, 24.8]);
  assert.deepEqual(getTrimRange(resolveSections(moveSection(split, 2, 100), DURATION), 2, "start", DURATION), [70, 129.8]);
  assert.deepEqual(getTrimRange(resolveSections(moveSection(split, 2, 100), DURATION), 2, "end", DURATION), [100.2, 130]);
  assert.deepEqual(getTrimRange(resolveSections(whole, 2), 0, "start", 2, 3), [0, 0]);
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
  const parts = resolveSections(split, DURATION);
  assert.deepEqual(toFileSections(parts, 2), [{ start: 0, end: 18, at: 2 }, { start: 18, end: 28, at: 20 }, { start: 28, end: 58, at: 30 }]);
  assert.deepEqual(toFileSections(parts, 25), [{ start: 0, end: 5, at: 25 }, { start: 5, end: 35, at: 30 }]);
});

test("drafts from before parts could move still open", () => {
  assert.deepEqual(resolveSections([{ start: 5, end: null, screen: null }], DURATION), [{ index: 0, start: 5, end: 60, screen: null, at: 5 }]);
});

test("only parts that follow each other in the recording are saved as one", () => {
  assert.deepEqual(joinSections([{ start: 1, end: 2, at: 1 }, { start: 2, end: 3, at: 2 }, { start: 4, end: 5, at: 3 }]), [
    { start: 1, end: 3, at: 1, gap: 0 },
    { start: 4, end: 5, at: 3, gap: 0 },
  ]);
  assert.deepEqual(joinSections([{ start: 1, end: 2, at: 1 }, { start: 2, end: 3, at: 4 }]).map(({ gap }) => gap), [2, 0]);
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
  ]) {
    assert.equal(areValidSections(bad), false);
  }
});

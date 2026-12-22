import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCount, formatViews, hasWatched } from "../src/lib/clipViews.js";

function played(...ranges) {
  return { length: ranges.length, start: (i) => ranges[i][0], end: (i) => ranges[i][1] };
}

test("a view needs 3 seconds of playback", () => {
  assert.equal(hasWatched(played([0, 2.9]), 30), false);
  assert.equal(hasWatched(played([0, 3]), 30), true);
});

test("skipped parts don't count as watched", () => {
  assert.equal(hasWatched(played([0, 1], [28, 29]), 30), false);
  assert.equal(hasWatched(played([0, 2], [28, 29]), 30), true);
});

test("clips shorter than 6 seconds need half their length", () => {
  assert.equal(hasWatched(played([0, 0.9]), 2), false);
  assert.equal(hasWatched(played([0, 1]), 2), true);
});

test("nothing counts before playback or before the length is known", () => {
  assert.equal(hasWatched(played(), 30), false);
  assert.equal(hasWatched(played([0, 5]), NaN), false);
});

test("formats view counts", () => {
  assert.equal(formatViews(0), "0 views");
  assert.equal(formatViews(1), "1 view");
  assert.equal(formatViews(1234), "1.2K views");
  assert.equal(formatCount(212), "212");
});

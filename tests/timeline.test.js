import test from "node:test";
import assert from "node:assert/strict";
import { formatTimecode, getFrameStep, getRulerStep, getRulerTicks, placeCutLabels, placeGrabArea, placeTrimLabels, snapTime } from "../src/lib/timeline.js";

test("formatTimecode rounds to tenths and carries into minutes and hours", () => {
  assert.equal(formatTimecode(0), "0:00.0");
  assert.equal(formatTimecode(12.34), "0:12.3");
  assert.equal(formatTimecode(59.96), "1:00.0");
  assert.equal(formatTimecode(3725.5), "1:02:05.5");
  assert.equal(formatTimecode(90, false), "1:30");
  assert.equal(formatTimecode(-1), "0:00.0");
  assert.equal(formatTimecode(NaN), "0:00.0");
});

test("the ruler's marks get closer together as you zoom in", () => {
  const width = 1000;
  assert.equal(getRulerStep(width / 30).step, 5);
  assert.equal(getRulerStep(width / 180).step, 15);
  assert.equal(getRulerStep(width / 7200).step, 600);
  assert.equal(getRulerStep(200).step, 0.5);
  assert.equal(getRulerStep(0.001).step, 3600);
});

test("getRulerTicks only returns the visible marks and labels every full step", () => {
  const ticks = getRulerTicks({ step: 10, minor: 2 }, 15, 31);
  assert.deepEqual(ticks.map((tick) => tick.time), [14, 16, 18, 20, 22, 24, 26, 28, 30]);
  assert.deepEqual(ticks.filter((tick) => tick.major).map((tick) => tick.time), [20, 30]);
});

test("snapTime picks the closest target in range", () => {
  assert.equal(snapTime(10.2, [10, 10.3], 0.5), 10.3);
  assert.equal(snapTime(10.2, [12], 0.5), 10.2);
  assert.equal(snapTime(10.2, [], 0.5), 10.2);
});

test("trim labels stay inside the timeline and never overlap", () => {
  assert.deepEqual(placeTrimLabels(0, 1000, 60, 1000), { start: 0, end: 940 });
  assert.deepEqual(placeTrimLabels(200, 500, 60, 1000), { start: 170, end: 470 });
  for (const [startX, endX] of [[0, 5], [500, 510], [995, 1000]]) {
    const { start, end } = placeTrimLabels(startX, endX, 60, 1000);
    assert.equal(end - start, 60);
    assert.ok(start >= 0 && end + 60 <= 1000);
  }
});

test("cut labels are left out when they'd cover another label", () => {
  const placed = placeCutLabels([100, 150, 400, 480], { start: 0, end: 500 }, 64);
  assert.deepEqual(placed, [{ index: 0, left: 68 }, { index: 2, left: 368 }]);
});

test("short bars get a wider area to grab that stays on the timeline", () => {
  assert.equal(placeGrabArea(100, 32, 900), null);
  assert.deepEqual(placeGrabArea(100, 4, 900), { left: -14, width: 32 });
  assert.deepEqual(placeGrabArea(100, 20, 900), { left: -10, width: 40 });
  assert.deepEqual(placeGrabArea(0, 4, 900), { left: 0, width: 32 });
  assert.deepEqual(placeGrabArea(896, 4, 900), { left: -28, width: 32 });
});

test("getFrameStep moves one frame from anywhere in a frame, even right on its edge", () => {
  const frameAt = (time, frameRate) => Math.floor(time * frameRate);
  for (const frameRate of [30, 60, 29.97]) {
    for (const frame of [5, 756, 5000]) {
      for (const within of [0, 0.5, 0.95]) {
        const time = (frame + within) / frameRate;
        assert.equal(frameAt(getFrameStep(time, 1, frameRate), frameRate), frame + 1);
        assert.equal(frameAt(getFrameStep(time, -1, frameRate), frameRate), frame - 1);
      }
    }
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { getClippingStatusLabel } from "../src/lib/clippingState.js";

const screens = [{ role: "primary", screenId: null }, { role: "secondary", screenId: 2 }];

test("says Clipping or Recording with the screen layout", () => {
  assert.equal(getClippingStatusLabel({ status: "ready", clipping: true, recordings: [screens[0]] }), "Clipping");
  assert.equal(getClippingStatusLabel({ status: "ready", clipping: true, recordings: [screens[0]], recordingStatus: "on" }), "Recording");
  assert.equal(getClippingStatusLabel({ status: "ready", clipping: true, recordings: screens }), "Clipping · 1 following you + 1 screen");
  assert.equal(getClippingStatusLabel({ status: "ready", clipping: false, recordings: screens, recordingStatus: "paused" }), "Recording · 1 following you + 1 screen");
});

test("keeps saying Recording while a recording saves with clipping off", () => {
  assert.equal(getClippingStatusLabel({ status: "ready", clipping: false, recordings: [screens[0]], recordingStatus: null }), "Recording");
});

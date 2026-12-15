import { test } from "node:test";
import assert from "node:assert/strict";
import { findOffset, mixAppTrack, parseDuration, readWav, writeWav } from "../electron/utils/appTracks.js";

function noise(length, seed) {
  let state = seed;
  return Float32Array.from({ length }, () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 1073741824 - 1;
  });
}

test("reads back the WAV it writes", () => {
  const samples = Int16Array.from([1, -2, 300, -32768, 32767, 0]);
  const { channels, samples: read } = readWav(writeWav(samples));
  assert.equal(channels, 2);
  assert.deepEqual([...read], [...samples]);
});

test("finds where the full mix copy starts in the clip", () => {
  const rate = 800;
  const source = noise(rate * 20, 7);
  const target = new Float32Array(rate * 12);
  const offset = -rate * 5 - 37;
  target.forEach((_value, i) => {
    target[i] = source[i - offset] * 0.5 + noise(1, i + 1)[0] * 0.2;
  });

  const match = findOffset(source, target, rate, offset + rate, rate * 3);
  assert.equal(match.offset, offset);
  assert.ok(match.correlation > 0.8);
});

test("reads the clip duration from ffmpeg's output", () => {
  assert.equal(parseDuration("  Duration: 00:03:04.67, start: 0.000000, bitrate: 30565 kb/s"), 184.67);
  assert.equal(parseDuration("Input #0, mov,mp4"), null);
});

test("lines each capture up with the clip and drops silent apps", () => {
  const capture = (startFrame, values) => ({ startFrame, samples: Int16Array.from(values.flatMap((value) => [value, value])) });

  const mixed = mixAppTrack([capture(98, [0, 0, 100, 200]), capture(101, [50, 32767])], 100, 4);
  assert.deepEqual([...mixed], [100, 100, 250, 250, 32767, 32767, 0, 0]);
  assert.equal(mixAppTrack([capture(100, [0, 5, -5, 0])], 100, 4), null);
  assert.equal(mixAppTrack([capture(0, [1000, 1000])], 100, 4), null);
});

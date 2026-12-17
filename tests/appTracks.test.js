import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_SAMPLE_RATE, findOffset, getMediaSegments, mixAppTrack, parseDuration, readChunkedTrack, readWav, writeWav } from "../electron/utils/appTracks.js";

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

  const mixed = mixAppTrack([capture(98, [0, 0, 100, 200]), capture(101, [50, 32767])], [{ start: 100, frames: 4 }]);
  assert.deepEqual([...mixed], [100, 100, 250, 250, 32767, 32767, 0, 0]);
  assert.equal(mixAppTrack([capture(100, [0, 5, -5, 0])], [{ start: 100, frames: 4 }]), null);
  assert.equal(mixAppTrack([capture(0, [1000, 1000])], [{ start: 100, frames: 4 }]), null);
  const resumed = mixAppTrack([capture(100, [100, 200, 300, 400, 500, 600])], [{ start: 100, frames: 2 }, { start: 104, frames: 2 }]);
  assert.deepEqual([...resumed].filter((_value, i) => i % 2 === 0), [100, 200, 500, 600]);
});

test("leaves paused stretches out of the media timeline", () => {
  assert.deepEqual(getMediaSegments(1000, 100), [{ start: 1000, frames: 100 }]);
  const pauses = [{ from: 1020, to: 1050 }, { from: 1070, to: 1080 }, { from: 500, to: 600 }];
  assert.deepEqual(getMediaSegments(1000, 100, pauses), [
    { start: 960, frames: 60 },
    { start: 1050, frames: 20 },
    { start: 1080, frames: 20 },
  ]);
  assert.deepEqual(getMediaSegments(1000, 100, [{ from: 1200, to: 1300 }]), [{ start: 1000, frames: 100 }]);
});

test("mixes a recording's chunk files into one track over the recording", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clipx-chunks-"));
  const writeChunks = (name, records) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, Buffer.concat(records.flatMap(([second, value]) => {
      const head = Buffer.alloc(8);
      head.writeBigUInt64LE(BigInt(second));
      return [head, Buffer.from(new Int16Array(APP_SAMPLE_RATE * 2).fill(value).buffer)];
    })));
    return file;
  };

  try {
    const files = [writeChunks("1-0.chunks", [[9, 7], [10, 1000], [12, -5]]), writeChunks("2-1.chunks", [[10, 32000]])];
    const half = APP_SAMPLE_RATE / 2;
    const blocks = [];
    for await (const block of readChunkedTrack(files, [{ start: 10 * APP_SAMPLE_RATE + half, frames: APP_SAMPLE_RATE * 2 }])) {
      blocks.push([...new Set(block)]);
      assert.equal(block.length, (blocks.length === 2 ? APP_SAMPLE_RATE : half) * 2);
    }
    assert.deepEqual(blocks, [[32767], [0], [-5]]);

    const split = [];
    for await (const block of readChunkedTrack(files, [{ start: 10 * APP_SAMPLE_RATE, frames: 100 }, { start: 10 * APP_SAMPLE_RATE + 200, frames: 100 }])) {
      split.push(block.length, block[0]);
    }
    assert.deepEqual(split, [200, 32767, 200, 32767]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

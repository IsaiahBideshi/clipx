import fs from "fs";

export const APP_SAMPLE_RATE = 48000;
export const APP_CHANNELS = 2;
export const AUDIBLE_LEVEL = 32;
const CHUNK_SAMPLES = APP_SAMPLE_RATE * APP_CHANNELS;
const CHUNK_RECORD_BYTES = 8 + CHUNK_SAMPLES * 2;

export function readWav(buffer) {
  let channels = APP_CHANNELS;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      channels = buffer.readUInt16LE(offset + 10);
    } else if (id === "data") {
      const start = offset + 8;
      const end = start + (Math.min(size, buffer.length - start) & ~1);
      return { channels, samples: new Int16Array(buffer.buffer.slice(buffer.byteOffset + start, buffer.byteOffset + end)) };
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error("The WAV file has no audio data.");
}

export function writeWav(samples, channels = APP_CHANNELS, sampleRate = APP_SAMPLE_RATE) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.byteLength, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]);
}

function correlate(source, target, lag, step = 1) {
  let dot = 0;
  let sourceEnergy = 0;
  let targetEnergy = 0;
  for (let i = Math.max(0, -lag); i < source.length && i + lag < target.length; i += step) {
    dot += source[i] * target[i + lag];
    sourceEnergy += source[i] * source[i];
    targetEnergy += target[i + lag] * target[i + lag];
  }
  return sourceEnergy && targetEnergy ? dot / Math.sqrt(sourceEnergy * targetEnergy) : 0;
}

function envelope(signal, size) {
  const out = new Float32Array(Math.floor(signal.length / size));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let j = i * size; j < (i + 1) * size; j++) {
      sum += signal[j] * signal[j];
    }
    out[i] = Math.sqrt(sum / size);
  }
  const mean = out.reduce((total, value) => total + value, 0) / (out.length || 1);
  return out.map((value) => value - mean);
}

export function findOffset(source, target, rate, expected, range) {
  const size = Math.round(rate / 100);
  const sourceEnvelope = envelope(source, size);
  const targetEnvelope = envelope(target, size);
  let coarse = { lag: Math.round(expected / size), correlation: -Infinity };
  for (let lag = Math.round((expected - range) / size); lag <= Math.round((expected + range) / size); lag++) {
    const correlation = correlate(sourceEnvelope, targetEnvelope, lag);
    if (correlation > coarse.correlation) {
      coarse = { lag, correlation };
    }
  }

  let fine = { offset: coarse.lag * size, correlation: -Infinity };
  for (let lag = (coarse.lag - 2) * size; lag <= (coarse.lag + 2) * size; lag++) {
    const correlation = correlate(source, target, lag, 2);
    if (correlation > fine.correlation) {
      fine = { offset: lag, correlation };
    }
  }
  return fine;
}

export function getMediaSegments(anchor, frames, pauses = []) {
  const segments = [];
  let end = anchor + frames;
  let remaining = frames;
  for (const pause of [...pauses].sort((a, b) => b.to - a.to)) {
    if (remaining <= 0) {
      break;
    }
    if (pause.to >= end) {
      continue;
    }
    const length = Math.min(remaining, end - pause.to);
    segments.unshift({ start: end - length, frames: length });
    remaining -= length;
    end = pause.from;
  }
  if (remaining > 0) {
    segments.unshift({ start: end - remaining, frames: remaining });
  }
  return segments;
}

export function mixAppTrack(captures, segments) {
  const clipFrames = segments.reduce((total, segment) => total + segment.frames, 0);
  const out = new Int16Array(clipFrames * APP_CHANNELS);
  let audible = false;
  let offset = 0;
  for (const segment of segments) {
    for (const { samples, startFrame } of captures) {
      const shift = startFrame - segment.start;
      const from = Math.max(0, -shift);
      const to = Math.min(samples.length / APP_CHANNELS, segment.frames - shift);
      for (let frame = from; frame < to; frame++) {
        for (let channel = 0; channel < APP_CHANNELS; channel++) {
          const at = (offset + frame + shift) * APP_CHANNELS + channel;
          const value = out[at] + samples[frame * APP_CHANNELS + channel];
          out[at] = Math.max(-32768, Math.min(32767, value));
          audible ||= Math.abs(value) >= AUDIBLE_LEVEL;
        }
      }
    }
    offset += segment.frames;
  }
  return audible ? out : null;
}

async function* readChunks(file) {
  const handle = await fs.promises.open(file);
  try {
    for (let position = 0; ; position += CHUNK_RECORD_BYTES) {
      const record = Buffer.alloc(CHUNK_RECORD_BYTES);
      const { bytesRead } = await handle.read(record, 0, CHUNK_RECORD_BYTES, position);
      if (bytesRead < CHUNK_RECORD_BYTES) {
        return;
      }
      yield { second: Number(record.readBigUInt64LE(0)), samples: new Int16Array(record.buffer, record.byteOffset + 8, CHUNK_SAMPLES) };
    }
  } finally {
    await handle.close();
  }
}

export async function* readChunkedTrack(files, segments) {
  const readers = files.map(readChunks);
  try {
    const heads = await Promise.all(readers.map((reader) => reader.next()));
    for (const { start, frames } of segments) {
      for (let second = Math.floor(start / APP_SAMPLE_RATE); second * APP_SAMPLE_RATE < start + frames; second++) {
        const block = new Int16Array(CHUNK_SAMPLES);
        for (let i = 0; i < readers.length; i++) {
          while (!heads[i].done && heads[i].value.second < second) {
            heads[i] = await readers[i].next();
          }
          if (!heads[i].done && heads[i].value.second === second) {
            const { samples } = heads[i].value;
            for (let j = 0; j < CHUNK_SAMPLES; j++) {
              block[j] = Math.max(-32768, Math.min(32767, block[j] + samples[j]));
            }
          }
        }
        const from = Math.max(0, start - second * APP_SAMPLE_RATE);
        const to = Math.min(APP_SAMPLE_RATE, start + frames - second * APP_SAMPLE_RATE);
        yield block.subarray(from * APP_CHANNELS, to * APP_CHANNELS);
      }
    }
  } finally {
    await Promise.all(readers.map((reader) => reader.return()));
  }
}

export function parseDuration(text) {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(text || ""));
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
}

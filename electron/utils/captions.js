const ENGINE_VERSION = "b5907";
const HUGGING_FACE = "https://huggingface.co";
const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2;
const WAV_HEADER_BYTES = 44;
const SPEECH_PADDING = 0.3;

export const ENGINE_DIR = `whisper-${ENGINE_VERSION}`;
export const ENGINE_ZIP = `${ENGINE_DIR}.zip`;
export const DETECTOR_FILE = "ggml-silero-v6.2.0.bin";
export const MODEL_FILE = "ggml-small-q5_1.bin";
export const MODEL_NAME = "small";
export const CAPTION_DOWNLOADS = [
  {
    file: ENGINE_ZIP,
    url: `https://github.com/ggml-org/whisper.cpp/releases/download/${ENGINE_VERSION}/whisper-bin-x64.zip`,
    sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
    size: 9168428,
  },
  {
    file: DETECTOR_FILE,
    url: `${HUGGING_FACE}/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/${DETECTOR_FILE}`,
    sha256: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
    size: 885098,
  },
  {
    file: MODEL_FILE,
    url: `${HUGGING_FACE}/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/${MODEL_FILE}`,
    sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    size: 190085487,
  },
];

export function areCaptionClipsValid(clips) {
  return Array.isArray(clips) && clips.length > 0 && clips.every((clip) => (
    typeof clip?.path === "string" &&
    Number.isInteger(clip.track) &&
    clip.track > 0 &&
    Array.isArray(clip.ranges) &&
    clip.ranges.length > 0 &&
    clip.ranges.every(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start)
  ));
}

export function getDecodeArgs(filePath, track, start, end) {
  return [
    "-v", "error",
    "-ss", String(start),
    "-t", String(end - start),
    "-i", filePath,
    "-map", `0:a:${track - 1}`,
    "-af", `aresample=${SAMPLE_RATE}:async=1:first_pts=0`,
    "-ac", "1",
    "-f", "s16le",
    "-",
  ];
}

export function findSpeech(output, ranges, length) {
  const spans = [];
  for (const [, from, to] of output.matchAll(/start = ([\d.]+), end = ([\d.]+)/g)) {
    const start = Math.max(0, from / 100 - SPEECH_PADDING);
    const end = Math.min(length, to / 100 + SPEECH_PADDING);
    const last = spans[spans.length - 1];
    if (last && start <= last.end) {
      last.end = end;
    } else {
      spans.push({ start, end });
    }
  }
  return spans.filter((span) => ranges.some((range) => span.start < range.end && span.end > range.start));
}

export function getAudioLength(audio) {
  return audio.length / BYTES_PER_SAMPLE / SAMPLE_RATE;
}

export function cutAudio(audio, spans) {
  const toByte = (time) => Math.round(time * SAMPLE_RATE) * BYTES_PER_SAMPLE;
  return Buffer.concat(spans.map(({ start, end }) => audio.subarray(toByte(start), toByte(end))));
}

export function toWav(audio) {
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write("RIFF", 0);
  header.writeUInt32LE(WAV_HEADER_BYTES - 8 + audio.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  header.write("data", 36);
  header.writeUInt32LE(audio.length, 40);
  return Buffer.concat([header, audio]);
}

function locate(spans, time) {
  let left = time;
  for (const span of spans) {
    const length = span.end - span.start;
    if (left < length) {
      return { span, start: span.start + left };
    }
    left -= length;
  }
  const span = spans[spans.length - 1];
  return { span, start: span.end };
}

export function placeWords(segments, spans, offset) {
  let time = 0;
  const words = segments
    .filter(({ text }) => text.trim())
    .map(({ text, tokens }) => {
      time = Math.max(time, (tokens.find((token) => token.t_dtw >= 0)?.t_dtw ?? 0) / 100);
      return { text, ...locate(spans, time) };
    });
  return words.map(({ text, span, start }, index) => {
    const next = words[index + 1];
    const end = next?.span === span ? next.start : Math.max(start, span.end - SPEECH_PADDING);
    return { text, start: offset + start, end: offset + end };
  });
}

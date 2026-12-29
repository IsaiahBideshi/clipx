import { test } from "node:test";
import assert from "node:assert/strict";
import { areCaptionClipsValid, cutAudio, findSpeech, getAudioLength, placeWords, toWav } from "../electron/utils/captions.js";
import { getCaptionClips, getSpokenWords, toCaptions } from "../src/lib/captions.js";
import { addSubtitles } from "../src/lib/texts.js";

const round = (value) => Math.round(value * 1000) / 1000;

function say(text, start = 0, seconds = 0.3) {
  return text.split(" ").map((word, index) => ({ text: ` ${word}`, at: round(start + index * seconds), end: round(start + (index + 1) * seconds) }));
}

const DETECTED = `Detected 3 speech segments:
Speech segment 0: start = 311.00, end = 416.00
Speech segment 1: start = 445.00, end = 617.00
Speech segment 2: start = 1216.00, end = 1277.00`;

test("speech close together is one stretch, and unused stretches are left out", () => {
  const spans = findSpeech(DETECTED, [{ start: 0, end: 20 }], 13).map(({ start, end }) => [round(start), round(end)]);
  assert.deepEqual(spans, [[2.81, 6.47], [11.86, 13]]);
  assert.equal(findSpeech(DETECTED, [{ start: 7, end: 20 }], 13).length, 1);
  assert.deepEqual(findSpeech("Detected 0 speech segments:", [{ start: 0, end: 20 }], 13), []);
});

test("words go back to where they were said once the silence is cut out", () => {
  const spans = [{ start: 3, end: 5 }, { start: 12, end: 14 }];
  const words = placeWords([
    { text: "", tokens: [{ t_dtw: -1 }] },
    { text: " Hello", tokens: [{ t_dtw: 30 }, { t_dtw: 50 }] },
    { text: " day.", tokens: [{ t_dtw: 100 }] },
    { text: " Watch", tokens: [{ t_dtw: -1 }, { t_dtw: 230 }] },
    { text: " out", tokens: [{ t_dtw: -1 }] },
    { text: " now", tokens: [{ t_dtw: 400 }] },
  ], spans, 100);
  assert.deepEqual(words.map(({ text, start, end }) => [text, round(start), round(end)]), [
    [" Hello", 103.3, 104],
    [" day.", 104, 104.7],
    [" Watch", 112.3, 112.3],
    [" out", 112.3, 114],
    [" now", 114, 114],
  ]);
});

test("cut audio keeps only the speech and gets a valid WAV header", () => {
  const audio = Buffer.alloc(16000 * 2 * 4);
  audio.writeInt16LE(123, 16000 * 2 * 3);
  const cut = cutAudio(audio, [{ start: 0, end: 0.5 }, { start: 3, end: 4 }]);
  assert.equal(getAudioLength(cut), 1.5);
  assert.equal(cut.readInt16LE(16000), 123);
  const wav = toWav(cut);
  assert.equal(wav.toString("latin1", 0, 4) + wav.toString("latin1", 8, 16) + wav.toString("latin1", 36, 40), "RIFFWAVEfmt data");
  assert.equal(wav.readUInt32LE(40), cut.length);
  assert.equal(wav.length, cut.length + 44);
});

test("only well-formed clips reach ffmpeg", () => {
  const clip = { path: "a.mp4", track: 2, ranges: [{ start: 0, end: 5 }] };
  assert.ok(areCaptionClipsValid([clip]));
  assert.ok(!areCaptionClipsValid([]));
  assert.ok(!areCaptionClipsValid([{ ...clip, track: "2" }]));
  assert.ok(!areCaptionClipsValid([{ ...clip, ranges: [{ start: 5, end: 5 }] }]));
});

test("muted parts aren't listened to, and each clip is listened to once", () => {
  const parts = [
    { sourcePath: "a", start: 0, end: 4 },
    { sourcePath: "b", start: 0, end: 3 },
    { sourcePath: "a", start: 8, end: 9 },
    { sourcePath: "c", start: 0, end: 3, muted: true },
  ];
  assert.deepEqual(getCaptionClips(parts, ({ sourcePath }) => (sourcePath === "a" ? 2 : 1)), [
    { path: "a", track: 2, ranges: [{ start: 0, end: 4 }, { start: 8, end: 9 }] },
    { path: "b", track: 1, ranges: [{ start: 0, end: 3 }] },
  ]);
});

test("words follow the parts they're in, with their speed", () => {
  const clips = [{ path: "a", words: [{ text: " one", start: 1, end: 1.4 }, { text: " cut", start: 5, end: 5.4 }, { text: " two", start: 9, end: 9.4 }] }];
  const parts = [
    { index: 0, sourcePath: "a", start: 0, end: 2, at: 0, speed: 1 },
    { index: 1, sourcePath: "a", start: 8, end: 10, at: 6, speed: 2 },
    { index: 2, sourcePath: "a", start: 8, end: 10, at: 9, speed: 1, muted: true },
  ];
  assert.deepEqual(getSpokenWords(clips, parts).map(({ text, at, end }) => [text, round(at), round(end)]), [[" one", 1, 1.4], [" two", 6.5, 6.7]]);
});

test("a word before the cut is kept when the pause after it is trimmed off", () => {
  const clips = [{ path: "a", words: [{ text: " Go", start: 1, end: 1.8 }, { text: " left", start: 1.8, end: 2 }] }];
  const words = getSpokenWords(clips, [{ index: 0, sourcePath: "a", start: 0, end: 1.3, at: 0, speed: 1 }]);
  assert.deepEqual(words.map(({ text, end }) => [text, end]), [[" Go", 1.3]]);
});

test("a caption never runs over a cut into the next part", () => {
  const clips = [
    { path: "a", words: [{ text: " I", start: 1, end: 1.4 }, { text: " was", start: 1.4, end: 2.2 }] },
    { path: "b", words: [{ text: " Hello", start: 0.1, end: 0.6 }] },
  ];
  const parts = [
    { index: 1, sourcePath: "a", start: 0, end: 2, at: 0, speed: 1 },
    { index: 0, sourcePath: "b", start: 0, end: 3, at: 2, speed: 1 },
  ];
  const captions = toCaptions(getSpokenWords(clips, parts), 5);
  assert.deepEqual(captions.map(({ text, at, length }) => [text, round(at), round(length)]), [["I was", 1, 1.1], ["Hello", 2.1, 1]]);
});

test("captions break at pauses and sentences, and stay on long enough to read", () => {
  const captions = toCaptions([...say("Go left now.", 1, 0.5), ...say("He is there.", 2.5), ...say("Nice", 10)], 10.5);
  assert.deepEqual(captions.map(({ text, at, length }) => [text, round(at), round(length)]), [
    ["Go left now.", 1, 1.5],
    ["He is there.", 2.5, 1.2],
    ["Nice", 10, 0.5],
  ]);
});

test("long sentences are split into even captions, after punctuation when possible", () => {
  const captions = toCaptions(say("I cannot believe that just happened, that was the best shot I have ever seen in my life."), 60);
  assert.deepEqual(captions.map(({ text }) => text), ["I cannot believe that just happened,", "that was the best shot I", "have ever seen in my life."]);
  captions.slice(1).forEach((caption, index) => assert.ok(captions[index].at + captions[index].length <= caption.at + 0.0001));
});

test("captions copy the subtitles' style and leave the ones already there alone", () => {
  const own = { kind: "subtitle", text: "Mine", at: 2, length: 2, x: 0.5, y: 0.2, size: 0.1, font: "Impact", color: "#ffe14d", look: "box" };
  const texts = addSubtitles([own], [
    { text: "before", at: 0, length: 2.2 },
    { text: "same", at: 2.1, length: 2 },
    { text: "after", at: 3.9, length: 1 },
  ]);
  assert.equal(texts[0], own);
  assert.deepEqual(texts.slice(1).map(({ text, at, length, font, y }) => [text, round(at), round(length), font, y]), [
    ["before", 0, 2, "Impact", 0.2],
    ["after", 4, 0.9, "Impact", 0.2],
  ]);
  assert.equal(addSubtitles([], [{ text: "new", at: 1, length: 1 }])[0].kind, "subtitle");
});

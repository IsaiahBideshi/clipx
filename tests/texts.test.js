import test from "node:test";
import assert from "node:assert/strict";
import { closeGap, deleteSection, moveSection, setSectionSpeed, splitSection, trimSection } from "../src/lib/sections.js";
import { addText, changeParts, changeText, deletePart, getTextRange, getTextRows, getTextSpans, wrapText } from "../src/lib/texts.js";

const DURATION = 60;
const whole = [{ start: 0, end: null, screen: null, moved: 0 }];
const split = splitSection(splitSection(whole, 20, DURATION), 30, DURATION);
const text = (at, length = 3, more = {}) => ({ kind: "text", text: "Hi", at, length, ...more });
const subtitle = (at, length = 3, more = {}) => text(at, length, { kind: "subtitle", ...more });
const spots = (texts) => texts.map(({ at, length }) => [at, length]);

test("new text starts at the playhead and stays inside the clip", () => {
  assert.deepEqual(spots(addText([], "text", 5, 0, 60)), [[5, 3]]);
  assert.deepEqual(spots(addText([], "text", 60, 0, 60)), [[57, 3]]);
  assert.deepEqual(spots(addText([], "subtitle", 9, 10, 12)), [[10, 2]]);
});

test("a new subtitle goes in the next free place and takes the others' style", () => {
  const subtitles = [subtitle(5, 3, { color: "#ffe14d" }), subtitle(10)];
  const added = addText(subtitles, "subtitle", 6, 0, 60)[2];
  assert.deepEqual([added.at, added.length, added.color, added.text], [8, 2, "#ffe14d", "Subtitle"]);
  assert.deepEqual(spots(addText(subtitles, "subtitle", 4, 0, 60)).at(-1), [4, 1]);
  assert.deepEqual(spots(addText([subtitle(5), subtitle(8.1)], "subtitle", 6, 0, 60)).at(-1), [11.1, 3]);
  assert.deepEqual(spots(addText([subtitle(50, 10)], "subtitle", 55, 0, 60)).at(-1), [57, 3]);
});

test("changing one subtitle's style changes them all, but not its words or time", () => {
  const texts = [subtitle(0), text(0), subtitle(5)];
  const styled = changeText(texts, 0, { color: "#ff0000" });
  assert.deepEqual(styled.map(({ color }) => color), ["#ff0000", undefined, "#ff0000"]);
  assert.deepEqual(changeText(texts, 0, { text: "Yo", at: 1 }).map((item) => [item.text, item.at]), [["Yo", 1], ["Hi", 0], ["Hi", 5]]);
  assert.deepEqual(changeText(texts, 1, { color: "#ff0000" }).map(({ color }) => color), [undefined, "#ff0000", undefined]);
});

test("text that overlaps gets its own row, and subtitles stay below", () => {
  const rows = getTextRows([subtitle(0), text(0), text(2), text(3)]);
  assert.deepEqual(rows.map((row) => row.map(({ index }) => index)), [[1, 3], [2], [0]]);
});

test("a subtitle's edges stop at its neighbours, text can overlap", () => {
  const texts = [subtitle(0, 4), subtitle(5), subtitle(10), text(1), text(2)];
  assert.deepEqual(getTextRange(texts, 1, "start", DURATION), [4, 7.8]);
  assert.deepEqual(getTextRange(texts, 1, "end", DURATION), [5.2, 10]);
  assert.deepEqual(getTextRange(texts, 4, "start", DURATION), [0, 4.8]);
  assert.deepEqual(getTextRange(texts, 4, "end", DURATION), [2.2, 60]);
});

test("text follows the part it starts on", () => {
  const edit = { sections: split, texts: [text(5), text(22), text(29, 3), text(40)] };
  const change = (next) => spots(changeParts(edit, next, DURATION).texts);
  assert.deepEqual(change(trimSection(split, 0, "end", 15, DURATION)), [[5, 3], [17, 3], [24, 3], [35, 3]]);
  assert.deepEqual(change(trimSection(split, 1, "start", 21, DURATION)), [[5, 3], [22, 3], [29, 3], [40, 3]]);
  assert.deepEqual(change(moveSection(split, 1, 70)), [[5, 3], [72, 3], [79, 3], [40, 3]]);
  assert.deepEqual(change(setSectionSpeed(split, 1, 2, DURATION)), [[5, 3], [21, 1.5], [24.5, 3], [35, 3]]);

  const slow = changeParts({ sections: whole, texts: [text(10)] }, setSectionSpeed(whole, 0, 0.5, DURATION), DURATION);
  assert.deepEqual(spots(slow.texts), [[20, 6]]);
});

test("deleting a part takes its text along and shortens text that runs over it", () => {
  const texts = [text(5), text(22), text(18, 4), text(15, 20), text(28, 5), text(40)];
  const after = deletePart({ sections: split, texts }, deleteSection(split, 1, DURATION), 1, DURATION);
  assert.deepEqual(spots(after.texts), [[5, 3], [18, 2], [15, 10], [20, 3], [30, 3]]);

  const spaced = moveSection(split, 2, 40);
  const closed = changeParts({ sections: spaced, texts: [text(32), text(45)] }, closeGap(spaced, 35, DURATION), DURATION);
  assert.deepEqual(spots(closed.texts), [[32, 3], [35, 3]]);
});

test("the export gets one picture for each change of text, over the clip's own range", () => {
  const sections = [{ start: 10, end: 20, at: 10 }, { start: 30, end: 40, at: 25 }];
  const spans = getTextSpans([text(8, 4), text(15, 3), subtitle(16, 1), text(50), text(20, 2, { text: " " })], sections);
  assert.deepEqual(spans.map(({ length, texts }) => [length, texts.length]), [[2, 1], [3, 0], [1, 1], [1, 2], [1, 1], [17, 0]]);
  assert.deepEqual(getTextSpans([text(50)], sections), []);
  assert.deepEqual(getTextSpans([text(5)], []), []);
});

test("long lines wrap between words", () => {
  const measure = (line) => line.length;
  assert.deepEqual(wrapText("one two three\nfour", 7, measure), ["one two", "three", "four"]);
  assert.deepEqual(wrapText("unbreakable word", 5, measure), ["unbreakable", "word"]);
  assert.deepEqual(wrapText("", 5, measure), [""]);
});

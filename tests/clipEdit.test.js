import test from "node:test";
import assert from "node:assert/strict";
import { createDraft, createEdit, createHistory, hasDraftChanges, hasEdits, pushEdit, redoEdit, undoEdit } from "../src/lib/clipEdit.js";

const trim = (start) => createEdit({ start });

test("hasEdits ignores an untouched clip and volumes put back to 100%", () => {
  assert.equal(hasEdits(createEdit()), false);
  assert.equal(hasEdits(createEdit({ levels: { 2: { volume: 100, muted: false } } })), false);
  assert.equal(hasEdits(createEdit({ levels: { 2: { volume: 50, muted: false } } })), true);
  assert.equal(hasEdits(createEdit({ levels: { 2: { volume: 100, muted: true } } })), true);
  assert.equal(hasEdits(createEdit({ start: 1 })), true);
  assert.equal(hasEdits(createEdit({ end: 5 })), true);
  assert.equal(hasEdits(createEdit({ screen: "C:\\Screen 2.mp4" })), true);
  assert.equal(hasEdits({ ...createEdit(), vertical: true }), true);
  assert.equal(hasEdits({ ...createEdit(), texts: [{ kind: "text", text: "Hi", at: 0, length: 3 }] }), true);
  assert.equal(hasEdits({ ...createEdit(), sections: [{ start: 0, end: null, screen: null, speed: 2 }] }), true);
  assert.equal(hasEdits({ ...createEdit(), sections: [{ start: 0, end: null, screen: null, muted: true }] }), true);
  assert.equal(hasEdits({ ...createEdit(), sections: [{ start: 0, end: null, screen: null, clip: "C:\\Other.mp4", clipDuration: 9 }] }), true);
  assert.equal(hasEdits({ ...createEdit(), sections: [{ start: 0, end: 5, screen: null }, { start: 5, end: null, screen: null }] }), true);
});

test("a draft is kept for edits or publish details, and filled in when parts are missing", () => {
  assert.equal(hasDraftChanges(createDraft(null)), false);
  assert.equal(hasDraftChanges(createDraft(createEdit({ start: 1 }))), true);
  assert.equal(hasDraftChanges(createDraft({ details: { title: "Ace" } })), true);
  assert.equal(hasDraftChanges(createDraft({ details: { tags: ["funny"] } })), true);
  assert.equal(hasDraftChanges(createDraft({ details: { visibility: "private" } })), true);
  assert.equal(hasDraftChanges(createDraft({ details: { game: null } })), true);
  assert.deepEqual(createDraft({ details: { title: "Ace" } }), {
    ...createEdit(),
    details: { title: "Ace", tags: [], visibility: "public" },
  });
});

test("undo and redo step through edits", () => {
  let history = pushEdit(pushEdit(createHistory(trim(0)), trim(1)), trim(2));
  history = undoEdit(history);
  assert.deepEqual(history.present, trim(1));
  history = undoEdit(undoEdit(history));
  assert.deepEqual(history.present, trim(0));
  history = redoEdit(redoEdit(redoEdit(history)));
  assert.deepEqual(history.present, trim(2));
});

test("a new edit clears redo", () => {
  const history = pushEdit(undoEdit(pushEdit(createHistory(trim(0)), trim(1))), trim(5));
  assert.equal(history.future.length, 0);
  assert.deepEqual(undoEdit(history).present, trim(0));
});

test("a whole drag is one undo step, even when it starts without moving", () => {
  const drag = {};
  let history = createHistory(trim(0));
  for (const start of [0, 1, 2, 3]) {
    history = pushEdit(history, trim(start), drag);
  }
  assert.equal(history.past.length, 1);
  assert.deepEqual(undoEdit(history).present, trim(0));

  history = pushEdit(history, trim(4), {});
  assert.deepEqual(undoEdit(history).present, trim(3));
});

test("a drag that ends where it began leaves no undo step", () => {
  const drag = {};
  let history = pushEdit(createHistory(trim(0)), trim(1));
  history = pushEdit(pushEdit(history, trim(5), drag), trim(1), drag);
  assert.deepEqual(undoEdit(history).present, trim(0));
  history = pushEdit(pushEdit(history, trim(6), drag), trim(7), drag);
  assert.deepEqual(undoEdit(history).present, trim(1));
});

test("an edit that changes nothing isn't an undo step", () => {
  const history = createHistory(trim(1));
  assert.equal(pushEdit(history, trim(1)), history);
});

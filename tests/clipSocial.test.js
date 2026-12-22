import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canSeeComments,
  countReactions,
  fetchAllRows,
  findMentionQuery,
  formatReactors,
  formatTime,
  getTopReactions,
  splitMentions,
  spreadPins,
} from "../src/lib/clipSocial.js";

const sam = { id: "1", username: "Sam" };
const samOkafor = { id: "2", username: "Sam Okafor" };
const mentioned = (text, users) => splitMentions(text, users).filter((part) => part.user).map((part) => part.user.id);

function fakeQuery(total, maxRows, ranges = []) {
  return () => ({
    range: async (from, to) => {
      ranges.push(from);
      const length = Math.max(0, Math.min(to + 1, from + maxRows, total) - from);
      return { data: Array.from({ length }, (_, i) => from + i), count: total, error: null };
    },
  });
}

test("loads every row when there are more than one request returns", async () => {
  for (const [total, maxRows, requests] of [[0, 1000, 1], [1000, 1000, 1], [2300, 1000, 3], [250, 100, 3]]) {
    const ranges = [];
    const rows = await fetchAllRows(fakeQuery(total, maxRows, ranges));
    assert.deepEqual(rows, Array.from({ length: total }, (_, i) => i));
    assert.equal(ranges.length, requests);
  }
});

test("stops when rows disappear while loading, and fails when a request does", async () => {
  const gone = [{ data: [1, 2], count: 4 }, { data: [], count: 4 }];
  assert.deepEqual(await fetchAllRows(() => ({ range: async () => gone.shift() })), [1, 2]);
  const failing = [{ data: [1], count: 2 }, { data: null, error: new Error("offline") }];
  await assert.rejects(fetchAllRows(() => ({ range: async () => failing.shift() })), /offline/);
});

test("only people who can comment see the comments", () => {
  const clip = { owner_id: "me", tags: [{ user_id: "maya" }, { label: "Guest" }] };
  const sees = (access, userId, isFriend) => canSeeComments({ ...clip, comment_access: access }, userId, isFriend);

  for (const access of [undefined, "friends", "tagged", "off"]) {
    assert.equal(sees(access, "me", false), true);
    assert.equal(sees(access, "maya", false), false);
    assert.equal(sees(access, undefined, false), false);
  }
  assert.equal(sees("friends", "dev", true), true);
  assert.equal(sees("tagged", "dev", true), false);
  assert.equal(sees("tagged", "maya", true), true);
  assert.equal(sees("off", "maya", true), false);
});

test("counts reactions and sorts them by total", () => {
  const counts = countReactions([{ emoji: "wow" }, { emoji: "fire" }, { emoji: "wow" }]);
  assert.deepEqual(counts, { wow: 2, fire: 1 });
  assert.deepEqual(getTopReactions(counts).map(({ key }) => key), ["wow", "fire"]);
  assert.deepEqual(getTopReactions(undefined), []);
});

test("lists who reacted and shortens long lists", () => {
  assert.equal(formatReactors(["You", "Maya"]), "You, Maya");
  assert.match(formatReactors(Array(11).fill("A")), / and 1 other$/);
  assert.match(formatReactors(Array(12).fill("A")), / and 2 others$/);
});

test("formats a moment in the clip", () => {
  assert.equal(formatTime(6.9), "0:06");
  assert.equal(formatTime(75), "1:15");
  assert.equal(formatTime(NaN), "0:00");
});

test("finds mentions, preferring the longest name", () => {
  assert.deepEqual(mentioned("@Sam Okafor look", [sam, samOkafor]), ["2"]);
  assert.deepEqual(mentioned("@sam, look @Sam Okafor!", [sam, samOkafor]), ["1", "2"]);
  assert.deepEqual(mentioned("@Samuel me@Sam", [sam]), []);
  assert.deepEqual(mentioned("@J.D. (x)+ hi", [{ id: "3", username: "J.D. (x)+" }]), ["3"]);
  assert.deepEqual(splitMentions("hi", []), [{ text: "hi" }]);
});

test("splitting keeps the whole comment", () => {
  const text = "a @Sam b\n@Sam Okafor";
  assert.equal(splitMentions(text, [sam, samOkafor]).map((part) => part.text).join(""), text);
});

test("the first of two people with the same name is the one mentioned", () => {
  assert.deepEqual(mentioned("@Sam", [{ id: "9", username: "sam" }, sam]), ["9"]);
});

test("finds the name being typed after an @", () => {
  assert.deepEqual(findMentionQuery("hey @Ma"), { start: 4, text: "ma" });
  assert.deepEqual(findMentionQuery("@"), { start: 0, text: "" });
  assert.equal(findMentionQuery("me@ma"), null);
  assert.equal(findMentionQuery("hey"), null);
});

test("pins far apart stay where they are", () => {
  assert.deepEqual(spreadPins([0.5, 0.1]), [0.5, 0.1]);
  assert.deepEqual(spreadPins([]), []);
});

test("pins on the same moment are spread out inside the timeline", () => {
  for (const at of [0, 0.5, 1]) {
    const placed = spreadPins([at, at, at]);
    assert.ok(placed[1] - placed[0] > 0.014 && placed[2] - placed[1] > 0.014);
    assert.ok(placed[0] >= 0 && placed[2] <= 1);
  }
  const many = spreadPins(Array(200).fill(1));
  assert.ok(Math.min(...many) > -1e-9 && Math.max(...many) <= 1);
});

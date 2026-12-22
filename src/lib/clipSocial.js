const MIN_PIN_GAP = 0.015;
const MAX_NAMES = 10;
const MAX_ROWS = 1000;

export const COMMENT_MAX_LENGTH = 300;

export const REACTIONS = [
  { key: "fire", emoji: "🔥", name: "Fire" },
  { key: "funny", emoji: "😂", name: "Funny" },
  { key: "wow", emoji: "😮", name: "Wow" },
  { key: "dead", emoji: "💀", name: "Dead" },
  { key: "clap", emoji: "👏", name: "Clap" },
  { key: "love", emoji: "❤️", name: "Love" },
];

export async function fetchAllRows(createQuery) {
  const rows = [];
  let total;
  do {
    const { data, count, error } = await createQuery().range(rows.length, rows.length + MAX_ROWS - 1);
    if (error) {
      throw error;
    }
    rows.push(...data);
    total = data.length ? count : 0;
  } while (rows.length < total);
  return rows;
}

export function canSeeComments(clip, userId, isFriend) {
  if (clip.owner_id === userId) {
    return true;
  }
  if (clip.comment_access === "tagged") {
    return isFriend && clip.tags.some((tag) => tag.user_id === userId);
  }
  return isFriend && clip.comment_access !== "off";
}

export function countReactions(rows) {
  const counts = {};
  for (const { emoji } of rows) {
    counts[emoji] = (counts[emoji] ?? 0) + 1;
  }
  return counts;
}

export function getTopReactions(counts) {
  return REACTIONS
    .filter(({ key }) => counts?.[key])
    .sort((a, b) => counts[b.key] - counts[a.key]);
}

export function formatReactors(names) {
  const hidden = names.length - MAX_NAMES;
  if (hidden <= 0) {
    return names.join(", ");
  }
  return `${names.slice(0, MAX_NAMES).join(", ")} and ${hidden} other${hidden === 1 ? "" : "s"}`;
}

export function formatTime(timeInSeconds) {
  if (!Number.isFinite(timeInSeconds) || timeInSeconds < 0) return "0:00";
  const minutes = Math.floor(timeInSeconds / 60);
  const seconds = Math.floor(timeInSeconds % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function spreadPins(positions) {
  const gap = Math.min(MIN_PIN_GAP, 1 / Math.max(1, positions.length - 1));
  const order = positions.map((_, index) => index).sort((a, b) => positions[a] - positions[b]);
  const placed = [...positions];
  let min = 0;
  for (const index of order) {
    placed[index] = Math.max(placed[index], min);
    min = placed[index] + gap;
  }
  let max = 1;
  for (const index of order.reverse()) {
    placed[index] = Math.min(placed[index], max);
    max = placed[index] - gap;
  }
  return placed;
}

export function splitMentions(text, users) {
  const names = users
    .map((user) => user.username)
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  if (!names.length) {
    return [{ text }];
  }

  const parts = [];
  let end = 0;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])@(${names.join("|")})(?![\\p{L}\\p{N}_])`, "giu");
  for (const match of text.matchAll(pattern)) {
    if (match.index > end) {
      parts.push({ text: text.slice(end, match.index) });
    }
    const name = match[1].toLowerCase();
    parts.push({ text: match[0], user: users.find((user) => user.username.toLowerCase() === name) });
    end = match.index + match[0].length;
  }
  if (end < text.length) {
    parts.push({ text: text.slice(end) });
  }
  return parts;
}

export function findMentionQuery(textBeforeCaret) {
  const match = textBeforeCaret.match(/(?:^|\s)@([^@\n]{0,40})$/);
  return match ? { start: textBeforeCaret.length - match[1].length - 1, text: match[1].toLowerCase() } : null;
}

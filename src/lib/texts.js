import { getSectionEnd, resolveSections } from "./sections.js";
import { clamp } from "./timeline.js";

export const MIN_TEXT_LENGTH = 0.2;
export const TEXT_FONTS = [
  { name: "Segoe UI", label: "Clean", weight: 700 },
  { name: "Arial Black", label: "Heavy", weight: 400 },
  { name: "Impact", label: "Impact", weight: 400 },
  { name: "Comic Sans MS", label: "Comic", weight: 700 },
  { name: "Georgia", label: "Classic", weight: 700 },
  { name: "Consolas", label: "Typed", weight: 700 },
];

const DEFAULT_TEXT_LENGTH = 3;
const TOUCHING_SECONDS = 0.001;
const SHORT_SIDE = 1080;
const MAX_TEXT_WIDTH = 0.9;
const LINE_HEIGHT = 1.25;
const NEW_TEXTS = {
  text: { text: "Your text", x: 0.5, y: 0.5, size: 0.1, font: "Segoe UI", color: "#ffffff", look: "outline" },
  subtitle: { text: "Subtitle", x: 0.5, y: 0.88, size: 0.06, font: "Segoe UI", color: "#ffffff", look: "outline" },
};

export function getTextEnd({ at, length }) {
  return at + length;
}

export function getVisibleTexts(texts, time) {
  return texts.filter((item) => time >= item.at && time < getTextEnd(item));
}

export function addText(texts, kind, time, start, end) {
  const latest = Math.max(start, end - DEFAULT_TEXT_LENGTH);
  const length = Math.min(DEFAULT_TEXT_LENGTH, end - start);
  const same = texts.filter((item) => item.kind === kind).sort((a, b) => a.at - b.at);
  if (kind === "text" || !same.length) {
    return [...texts, { kind, ...NEW_TEXTS[kind], at: clamp(time, start, latest), length }];
  }

  let at = Math.max(time, start);
  for (const item of same) {
    if (item.at - at < MIN_TEXT_LENGTH && getTextEnd(item) > at) {
      at = getTextEnd(item);
    }
  }
  if (end - at < MIN_TEXT_LENGTH) {
    at = latest;
  }
  const room = [end, ...same.map((item) => item.at)].map((next) => next - at).filter((seconds) => seconds >= MIN_TEXT_LENGTH);
  return [...texts, { ...same[0], text: NEW_TEXTS[kind].text, at, length: Math.min(length, ...room) }];
}

export function changeText(texts, index, patch) {
  const { text: _text, at: _at, length: _length, ...style } = patch;
  const { kind } = texts[index];
  return texts.map((item, position) => {
    if (position === index) {
      return { ...item, ...patch };
    }
    return kind === "subtitle" && item.kind === kind ? { ...item, ...style } : item;
  });
}

export function getTextRange(texts, index, edge, total) {
  const item = texts[index];
  const others = item.kind === "subtitle" ? texts.filter((other) => other !== item && other.kind === item.kind) : [];
  if (edge === "start") {
    const latest = getTextEnd(item) - MIN_TEXT_LENGTH;
    return [Math.min(latest, Math.max(0, ...others.map(getTextEnd).filter((end) => end <= item.at + TOUCHING_SECONDS))), latest];
  }
  const earliest = item.at + MIN_TEXT_LENGTH;
  return [earliest, Math.max(earliest, Math.min(total, ...others.map(({ at }) => at).filter((at) => at >= getTextEnd(item) - TOUCHING_SECONDS)))];
}

export function getTextRows(texts) {
  return ["text", "subtitle"].flatMap((kind) => {
    const rows = [];
    texts.forEach((item, index) => {
      if (item.kind !== kind) {
        return;
      }
      const isFree = (row) => row.every(({ item: other }) => item.at >= getTextEnd(other) - TOUCHING_SECONDS || other.at >= getTextEnd(item) - TOUCHING_SECONDS);
      const row = rows.find(isFree) ?? rows[rows.push([]) - 1];
      row.push({ index, item });
    });
    return rows;
  });
}

function isInside(time, part) {
  return time >= part.at - TOUCHING_SECONDS && time < getSectionEnd(part) - TOUCHING_SECONDS;
}

function carryTexts(texts, before, after) {
  return texts.map((item) => {
    const from = before.find((part) => isInside(item.at, part));
    const to = from && after.find((part) => part.index === from.index);
    if (!to) {
      return item;
    }
    const at = to.at + (from.start + (item.at - from.at) * from.speed - to.start) / to.speed;
    const length = getTextEnd(item) <= getSectionEnd(from) + TOUCHING_SECONDS ? (item.length * from.speed) / to.speed : item.length;
    return { ...item, at, length };
  });
}

export function changeParts({ sections, texts }, next, duration) {
  return { sections: next, texts: carryTexts(texts, resolveSections(sections, duration), resolveSections(next, duration)) };
}

export function deletePart({ sections, texts }, next, index, duration) {
  const before = resolveSections(sections, duration);
  const deleted = before.find((part) => part.index === index);
  const end = getSectionEnd(deleted);
  const left = before
    .filter((part) => part !== deleted)
    .map((part) => ({ ...part, index: part.index > index ? part.index - 1 : part.index }));
  const kept = texts
    .map((item) => ({
      ...item,
      at: isInside(item.at, deleted) ? end : item.at,
      length: item.length - Math.max(0, Math.min(getTextEnd(item), end) - Math.max(item.at, deleted.at)),
    }))
    .filter(({ length }) => length > TOUCHING_SECONDS);
  return { sections: next, texts: carryTexts(kept, left, resolveSections(next, duration)) };
}

export function getTextSpans(texts, sections) {
  if (!sections.length) {
    return [];
  }

  const start = sections[0].at;
  const end = getSectionEnd(sections[sections.length - 1]);
  const shown = texts.filter((item) => item.text.trim());
  const times = [start, end, ...shown.flatMap((item) => [item.at, getTextEnd(item)])]
    .filter((time) => time >= start && time <= end)
    .sort((a, b) => a - b)
    .filter((time, index, sorted) => index === 0 || time - sorted[index - 1] >= TOUCHING_SECONDS);
  const spans = times.slice(1).map((time, index) => ({
    length: time - times[index],
    texts: getVisibleTexts(shown, (times[index] + time) / 2),
  }));
  return spans.some((span) => span.texts.length) ? spans : [];
}

export function wrapText(text, maxWidth, measure) {
  return text.split("\n").flatMap((paragraph) => {
    const lines = [""];
    for (const word of paragraph.split(" ")) {
      const line = lines[lines.length - 1];
      const longer = line ? `${line} ${word}` : word;
      if (line && measure(longer) > maxWidth) {
        lines.push(word);
      } else {
        lines[lines.length - 1] = longer;
      }
    }
    return lines;
  });
}

function getDrawingSize({ width, height }) {
  const scale = SHORT_SIDE / Math.min(width, height);
  return { width: width * scale, height: height * scale };
}

function isDark(color) {
  const [red, green, blue] = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16));
  return red * 0.299 + green * 0.587 + blue * 0.114 < 90;
}

let measuringContext = null;

function layOutText(item, frame) {
  measuringContext ??= document.createElement("canvas").getContext("2d");
  const { width, height } = getDrawingSize(frame);
  const { name, weight } = TEXT_FONTS.find((font) => font.name === item.font) ?? TEXT_FONTS[0];
  const getFont = (size) => `${weight} ${size}px "${name}", "Segoe UI", sans-serif`;
  const measure = (line) => measuringContext.measureText(line).width;
  const maxWidth = width * MAX_TEXT_WIDTH;
  measuringContext.font = getFont(item.size * SHORT_SIDE);
  const lines = wrapText(item.text, maxWidth, measure);
  const widest = Math.max(1, ...lines.map(measure));
  const shrink = Math.min(1, maxWidth / widest);
  const size = item.size * SHORT_SIDE * shrink;
  const boxWidth = Math.min(width, widest * shrink + size * 0.6);
  const boxHeight = lines.length * size * LINE_HEIGHT + size * 0.2;
  return {
    lines,
    size,
    font: getFont(size),
    left: clamp(item.x * width - boxWidth / 2, 0, width - boxWidth),
    top: clamp(item.y * height - boxHeight / 2, 0, Math.max(0, height - boxHeight)),
    width: boxWidth,
    height: boxHeight,
  };
}

export function getTextBox(item, frame) {
  const { width, height } = getDrawingSize(frame);
  const box = layOutText(item, frame);
  return { left: box.left / width, top: box.top / height, width: box.width / width, height: box.height / height };
}

export function drawTexts(canvas, texts, frame) {
  const context = canvas.getContext("2d");
  const { width, height } = getDrawingSize(frame);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineJoin = "round";

  for (const item of texts) {
    const { lines, size, font, left, top, ...box } = layOutText(item, frame);
    const contrast = isDark(item.color) ? "255, 255, 255" : "0, 0, 0";
    if (item.look === "box" && item.text.trim()) {
      context.fillStyle = `rgba(${contrast}, 0.7)`;
      context.beginPath();
      context.roundRect(left, top, box.width, box.height, size * 0.2);
      context.fill();
    }
    context.font = font;
    context.fillStyle = item.color;
    context.strokeStyle = `rgb(${contrast})`;
    context.lineWidth = size * 0.16;
    lines.forEach((line, index) => {
      const x = left + box.width / 2;
      const y = top + size * 0.1 + (index + 0.5) * size * LINE_HEIGHT;
      if (item.look === "outline") {
        context.strokeText(line, x, y);
      }
      context.fillText(line, x, y);
    });
  }
}

export async function drawTextSpans(spans, frame) {
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const pictures = [];
  for (const { length, texts } of spans) {
    drawTexts(canvas, texts, frame);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    pictures.push({ length, png: new Uint8Array(await blob.arrayBuffer()) });
  }
  return pictures;
}

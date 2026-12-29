import { getEffectBox, getPixelArea } from "../../electron/utils/clipEffects.js";
import { FRAME_MIDDLE_SECONDS } from "../../electron/utils/clipSections.js";
import { NEW_EFFECTS } from "./effects.js";
import { getImageSpans, loadImage } from "./images.js";
import { getSectionEnd, isInClip, resolveSections } from "./sections.js";
import { clamp } from "./timeline.js";

const MIN_NEW_LENGTH = 0.2;
const SHORT_TEXT_LENGTH = 0.05;
const MUSIC_SECONDS = 20;
export const TEXT_SIZES = { text: [0.03, 0.3], subtitle: [0.03, 0.3], image: [0.05, 2] };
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
const UNDER_TEXT = ["image", "effect"];
const NEW_TEXTS = {
  text: { text: "Your text", x: 0.5, y: 0.5, size: 0.1, font: "Segoe UI", color: "#ffffff", look: "outline" },
  subtitle: { text: "Subtitle", x: 0.5, y: 0.88, size: 0.06, font: "Segoe UI", color: "#ffffff", look: "outline" },
  image: { x: 0.5, y: 0.5, size: 0.5 },
  sound: { from: 0, volume: 100, fadeIn: 0, fadeOut: 0 },
};

export function getTextEnd({ at, length }) {
  return at + length;
}

export function getSteps(texts, kinds, selected, time) {
  const items = texts
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => kinds.includes(item.kind))
    .sort((a, b) => a.item.at - b.item.at);
  const position = items.findIndex(({ index }) => index === selected);
  const [previous, next] = position === -1
    ? [items.findLast(({ item }) => item.at <= time), items.find(({ item }) => item.at > time)]
    : [items[position - 1], items[position + 1]];
  return { position, count: items.length, previous, next };
}

function getDepth({ kind }) {
  return UNDER_TEXT.indexOf(kind);
}

export function getVisibleTexts(texts, time) {
  return texts
    .filter((item) => item.kind !== "sound" && time >= item.at - FRAME_MIDDLE_SECONDS && time < getTextEnd(item) - FRAME_MIDDLE_SECONDS)
    .sort((a, b) => getDepth(b) - getDepth(a));
}

function addSound(texts, time, start, end, sound) {
  const at = end - time < Math.min(MIN_NEW_LENGTH, sound.duration) ? Math.max(start, end - sound.duration) : Math.max(start, time);
  const length = Math.min(sound.duration, end - at);
  return [...texts, { kind: "sound", ...NEW_TEXTS.sound, music: sound.duration >= MUSIC_SECONDS, ...sound, at, length }];
}

export function addText(texts, kind, time, start, end, more = {}) {
  if (kind === "sound") {
    return addSound(texts, time, start, end, more);
  }

  const { seconds = DEFAULT_TEXT_LENGTH, ...effect } = NEW_EFFECTS[more.effect] ?? {};
  const latest = Math.max(start, end - seconds);
  const length = Math.min(seconds, end - start);
  const same = texts.filter((item) => item.kind === kind).sort((a, b) => a.at - b.at);
  if (kind !== "subtitle" || !same.length) {
    return [...texts, { kind, ...NEW_TEXTS[kind], ...effect, ...more, at: clamp(time, start, latest), length }];
  }

  let at = Math.max(time, start);
  for (const item of same) {
    if (item.at - at < MIN_NEW_LENGTH && getTextEnd(item) > at) {
      at = getTextEnd(item);
    }
  }
  if (end - at < MIN_NEW_LENGTH) {
    at = latest;
  }
  const room = [end, ...same.map((item) => item.at)].map((next) => next - at).filter((seconds) => seconds >= MIN_NEW_LENGTH);
  return [...texts, { ...same[0], text: NEW_TEXTS[kind].text, at, length: Math.min(length, ...room) }];
}

export function addSubtitles(texts, subtitles) {
  const others = texts.filter((item) => item.kind === "subtitle");
  const style = others[0] ?? { kind: "subtitle", ...NEW_TEXTS.subtitle };
  const added = subtitles.flatMap((item) => {
    const at = Math.max(item.at, ...others.filter((other) => other.at <= item.at).map(getTextEnd));
    const end = Math.min(getTextEnd(item), ...others.filter((other) => other.at > item.at).map((other) => other.at));
    return end - at > item.length / 2 ? [{ ...style, text: item.text, at, length: end - at }] : [];
  });
  return [...texts, ...added];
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

export function getTextRange(texts, index, edge, total, minLength) {
  const item = texts[index];
  const shortest = Math.min(minLength, item.length);
  const others = item.kind === "subtitle" ? texts.filter((other) => other !== item && other.kind === item.kind) : [];
  const [first, last] = item.kind === "sound" ? [item.at - item.from, item.at - item.from + item.duration] : [0, total];
  if (edge === "start") {
    const latest = getTextEnd(item) - shortest;
    return [Math.min(latest, Math.max(0, first, ...others.map(getTextEnd).filter((end) => end <= item.at + TOUCHING_SECONDS))), latest];
  }
  const earliest = item.at + shortest;
  return [earliest, Math.max(earliest, Math.min(total, last, ...others.map(({ at }) => at).filter((at) => at >= getTextEnd(item) - TOUCHING_SECONDS)))];
}

export function getTextRows(texts, kinds = ["text", "subtitle", "image", "effect"]) {
  return kinds.flatMap((kind) => {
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
    const from = !item.music && before.find((part) => isInside(item.at, part));
    const to = from && after.find((part) => part.index === from.index);
    if (!to) {
      return item;
    }
    const at = to.at + (from.start + (item.at - from.at) * from.speed - to.start) / to.speed;
    const scales = item.kind !== "sound" && item.length > SHORT_TEXT_LENGTH && getTextEnd(item) <= getSectionEnd(from) + TOUCHING_SECONDS;
    const length = scales ? (item.length * from.speed) / to.speed : item.length;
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
    .filter((item) => item.kind !== "sound" || item.music || !isInside(item.at, deleted))
    .map((item) => (item.kind === "sound" ? item : {
      ...item,
      at: isInside(item.at, deleted) ? end : item.at,
      length: item.length - Math.max(0, Math.min(getTextEnd(item), end) - Math.max(item.at, deleted.at)),
    }))
    .filter(({ length }) => length > TOUCHING_SECONDS);
  return { sections: next, texts: carryTexts(kept, left, resolveSections(next, duration)) };
}

export function getShownTexts(texts, sections) {
  return texts.filter((item) => (item.kind === "image" || item.text?.trim()) && isInClip(item, sections));
}

export function getTextSpans(texts, sections) {
  const shown = getShownTexts(texts, sections).filter(({ kind }) => kind !== "image");
  if (!shown.length) {
    return [];
  }

  const start = sections[0].at;
  const end = getSectionEnd(sections[sections.length - 1]);
  const times = [start, end, ...shown.flatMap((item) => [item.at, getTextEnd(item)])]
    .filter((time) => time >= start && time <= end)
    .sort((a, b) => a - b)
    .filter((time, index, sorted) => index === 0 || time - sorted[index - 1] >= TOUCHING_SECONDS);
  return times.slice(1).map((time, index) => ({
    length: time - times[index],
    texts: getVisibleTexts(shown, (times[index] + time) / 2),
  }));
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

function layOutImage({ x, y, size, ratio }, frame) {
  const { width, height } = getDrawingSize(frame);
  const longest = size * SHORT_SIDE;
  const box = ratio > 1 ? { width: longest, height: longest / ratio } : { width: longest * ratio, height: longest };
  return { ...box, left: x * width - box.width / 2, top: y * height - box.height / 2 };
}

export function getTextBox(item, frame) {
  if (item.kind === "effect") {
    return getEffectBox(item);
  }

  const { width, height } = getDrawingSize(frame);
  const box = item.kind === "image" ? layOutImage(item, frame) : layOutText(item, frame);
  return { left: box.left / width, top: box.top / height, width: box.width / width, height: box.height / height };
}

export function drawTexts(canvas, texts, frame, area = { left: 0, top: 0, width: 1, height: 1 }) {
  const context = canvas.getContext("2d");
  const { width, height } = getDrawingSize(frame);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  const [scaleX, scaleY] = [canvas.width / area.width, canvas.height / area.height];
  context.setTransform(scaleX / width, 0, 0, scaleY / height, -area.left * scaleX, -area.top * scaleY);
  context.imageSmoothingQuality = "high";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineJoin = "round";

  for (const item of texts) {
    if (item.kind === "image") {
      const box = layOutImage(item, frame);
      if (item.picture) {
        context.drawImage(item.picture, box.left, box.top, box.width, box.height);
      }
      continue;
    }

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

async function toPng(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function drawImageLayer(item, start, end, frame) {
  const frames = await loadImage(item);
  const { left, top, width, height } = getPixelArea(getTextBox(item, frame), frame);
  const canvas = createCanvas(width, height);
  const area = { left: left / frame.width, top: top / frame.height, width: canvas.width / frame.width, height: canvas.height / frame.height };
  const spans = getImageSpans(item, frames, start, end);
  const used = [...new Set(spans.map((span) => span.frame))];
  const pngs = [];
  for (const index of used) {
    drawTexts(canvas, [{ ...item, picture: frames[index]?.picture }], frame, area);
    pngs.push(await toPng(canvas));
  }
  return { left, top, pngs, spans: spans.map((span) => ({ length: span.length, png: used.indexOf(span.frame) })) };
}

async function drawTextLayer(spans, frame) {
  const canvas = createCanvas(frame.width, frame.height);
  const pngs = [];
  for (const { texts } of spans) {
    drawTexts(canvas, texts, frame);
    pngs.push(await toPng(canvas));
  }
  return { left: 0, top: 0, pngs, spans: spans.map(({ length }, png) => ({ length, png })) };
}

export async function drawLayers(texts, sections, frame) {
  const layers = [];
  for (const item of getShownTexts(texts, sections).filter(({ kind }) => kind === "image")) {
    layers.push(await drawImageLayer(item, sections[0].at, getSectionEnd(sections[sections.length - 1]), frame));
  }
  const spans = getTextSpans(texts, sections);
  return spans.length ? [...layers, await drawTextLayer(spans, frame)] : layers;
}

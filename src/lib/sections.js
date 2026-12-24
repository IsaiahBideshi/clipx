import { clamp } from "./timeline.js";

export const MIN_SECTION_LENGTH = 0.2;
const TOUCHING_SECONDS = 0.001;

export function getSectionEnd({ start, end, at }) {
  return at + end - start;
}

export function resolveSections(sections, duration) {
  return sections
    .map(({ start, end, screen, moved = 0 }, index) => ({ index, start, end: Math.min(end ?? duration, duration), screen, at: start + moved }))
    .sort((a, b) => a.at - b.at);
}

export function toFileSections(parts, offset) {
  return parts
    .map(({ start, end, at }) => {
      const missing = Math.max(0, offset - start);
      return { start: start + missing - offset, end: end - offset, at: at + missing };
    })
    .filter(({ start, end }) => end > start);
}

export function locateTime(parts, time) {
  const found = parts.findIndex((part) => time < getSectionEnd(part));
  const position = found === -1 ? parts.length - 1 : found;
  const { start, end, at } = parts[position];
  return { position, gap: position > 0 && time < at - TOUCHING_SECONDS, source: clamp(start + time - at, start, end) };
}

export function getTrimRange(parts, position, edge, duration, minLength = MIN_SECTION_LENGTH) {
  const part = parts[position];
  if (edge === "start") {
    const min = Math.max(position ? getSectionEnd(parts[position - 1]) : 0, part.at - part.start);
    return [min, Math.max(min, getSectionEnd(part) - minLength)];
  }

  const max = Math.min(parts[position + 1]?.at ?? Infinity, duration + part.at - part.start);
  return [Math.min(max, part.at + minLength), max];
}

export function placeSection(others, length, at) {
  const places = [];
  let free = 0;
  for (const part of others) {
    if (part.at - free >= length - TOUCHING_SECONDS) {
      places.push(clamp(at, free, Math.max(free, part.at - length)));
    }
    free = getSectionEnd(part);
  }
  places.push(Math.max(at, free));
  return places.reduce((best, place) => (Math.abs(place - at) < Math.abs(best - at) ? place : best));
}

export function snapSection(at, length, targets, distance) {
  const offsets = targets.flatMap((target) => [target - at, target - at - length]);
  const nearest = offsets.reduce((best, offset) => (Math.abs(offset) < Math.abs(best) ? offset : best), Infinity);
  return Math.abs(nearest) <= distance ? at + nearest : at;
}

export function trimSection(sections, index, edge, time, duration) {
  return sections.map((section, position) => {
    if (position !== index) {
      return section;
    }

    const value = time - (section.moved ?? 0);
    return { ...section, [edge]: edge === "end" && value >= duration - TOUCHING_SECONDS ? null : value };
  });
}

export function moveSection(sections, index, at) {
  return sections.map((section, position) => (position === index ? { ...section, moved: at - section.start } : section));
}

export function splitSection(sections, time, duration) {
  const parts = resolveSections(sections, duration);
  const { position, gap, source } = locateTime(parts, time);
  const { index, start, end } = parts[position];
  if (gap || source - start < MIN_SECTION_LENGTH || end - source < MIN_SECTION_LENGTH) {
    return sections;
  }
  return sections.flatMap((section, i) => (i === index ? [{ ...section, end: source }, { ...section, start: source }] : [section]));
}

function closeUp(sections, from, seconds) {
  return sections.map((section) => {
    const moved = section.moved ?? 0;
    return section.start + moved >= from ? { ...section, moved: moved - seconds } : section;
  });
}

export function deleteSection(sections, index, duration) {
  if (sections.length < 2) {
    return sections;
  }

  const parts = resolveSections(sections, duration);
  const position = parts.findIndex((part) => part.index === index);
  const { start, end } = parts[position];
  const next = parts[position + 1];
  const closed = position > 0 && next ? closeUp(sections, next.at, end - start) : sections;
  const left = closed.filter((_section, i) => i !== index);
  return left.length === 1 ? [{ ...left[0], moved: 0 }] : left;
}

export function closeGap(sections, time, duration) {
  const parts = resolveSections(sections, duration);
  const { position, gap } = locateTime(parts, time);
  return gap ? closeUp(sections, parts[position].at, parts[position].at - getSectionEnd(parts[position - 1])) : sections;
}

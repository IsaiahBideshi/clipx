import { getPartFrames } from "../../electron/utils/clipSections.js";
import { clamp } from "./timeline.js";

export const MIN_SECTION_LENGTH = 0.2;
export const CENTER_CROP = 0.5;
const TOUCHING_SECONDS = 0.001;

export function getSectionEnd({ start, end, at, speed = 1 }) {
  return at + (end - start) / speed;
}

export function isInClip({ at, length }, sections) {
  return sections.length > 0 && Math.min(getSectionEnd(sections[sections.length - 1]), at + length) - Math.max(sections[0].at, at) > TOUCHING_SECONDS;
}

export function resolveSections(sections, duration) {
  return sections
    .map(({ start, end, clip = null, clipDuration = duration, screen = null, moved = 0, speed = 1, muted = false, crop = CENTER_CROP }, index) => ({
      index,
      start,
      end: Math.min(end ?? clipDuration, clipDuration),
      at: sections.length > 1 ? start + moved : start / speed,
      clip,
      duration: clipDuration,
      screen,
      speed,
      muted,
      crop,
    }))
    .sort((a, b) => a.at - b.at);
}

export function toFileSections(parts) {
  return parts
    .map((part) => {
      const missing = Math.max(0, part.offset - part.start);
      return { ...part, start: part.start + missing - part.offset, end: part.end - part.offset, at: part.at + missing / part.speed };
    })
    .filter(({ start, end }) => end > start);
}

export function leaveOutParts(parts, isMissing) {
  const found = parts.filter((part) => !isMissing(part));
  if (!found.length) {
    return found;
  }

  const last = parts[parts.length - 1];
  const toMarker = (part, at) => ({ ...part, end: part.start, at });
  return [
    ...(isMissing(parts[0]) ? [toMarker(found[0], parts[0].at)] : []),
    ...found,
    ...(isMissing(last) ? [toMarker(found[found.length - 1], getSectionEnd(last))] : []),
  ];
}

export function locateTime(parts, time) {
  const found = parts.findIndex((part) => time < getSectionEnd(part));
  const position = found === -1 ? parts.length - 1 : found;
  const { start, end, at, speed = 1 } = parts[position];
  return { position, gap: position > 0 && time < at - TOUCHING_SECONDS, source: clamp(start + (time - at) * speed, start, end) };
}

export function getFrameTime(parts, time, getRate, frameRate) {
  const { position, gap } = parts.length ? locateTime(parts, time) : { gap: true };
  if (gap) {
    return time;
  }
  const { getIndex, getMiddle } = getPartFrames(parts[position], getRate(parts[position]), frameRate);
  return getMiddle(getIndex(time));
}

export function getFrameLength(parts, time, getRate, frameRate) {
  const { position, gap } = parts.length ? locateTime(parts, time) : { gap: true };
  return 1 / (gap ? frameRate : Math.min(frameRate, getRate(parts[position]) * parts[position].speed));
}

function getJoinedAfter(parts, position) {
  let last = position;
  while (last + 1 < parts.length && parts[last + 1].at - getSectionEnd(parts[last]) < TOUCHING_SECONDS) {
    last += 1;
  }
  return parts.slice(position + 1, last + 1);
}

export function getTrimRange(parts, position, edge, minLength = MIN_SECTION_LENGTH) {
  const part = parts[position];
  const { speed = 1 } = part;
  if (edge === "start") {
    const min = Math.max(position ? getSectionEnd(parts[position - 1]) : 0, part.at - part.start / speed);
    return [min, Math.max(min, getSectionEnd(part) - minLength)];
  }

  const joined = getJoinedAfter(parts, position);
  const lastJoined = joined.at(-1) ?? part;
  const room = (parts[position + joined.length + 1]?.at ?? Infinity) - getSectionEnd(lastJoined);
  const [next] = joined;
  const sourceEnd = next?.clip === part.clip && next.start >= part.end - TOUCHING_SECONDS ? next.start : part.duration;
  const max = Math.min(getSectionEnd(part) + room, part.at + (sourceEnd - part.start) / speed);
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

export function changeSection(sections, index, patch) {
  return sections.map((section, position) => (position === index ? { ...section, ...patch } : section));
}

export function trimSection(sections, index, edge, time, duration) {
  const parts = resolveSections(sections, duration);
  const position = parts.findIndex((part) => part.index === index);
  const part = parts[position];
  const source = part.start + (time - part.at) * part.speed;
  if (edge === "start") {
    return changeSection(sections, index, { start: source, moved: sections.length > 1 ? time - source : 0 });
  }

  const joined = getJoinedAfter(parts, position).map((next) => next.index);
  return sections.map((section, i) => {
    if (i === index) {
      return { ...section, end: source >= part.duration - TOUCHING_SECONDS ? null : source };
    }
    return joined.includes(i) ? { ...section, moved: (section.moved ?? 0) + time - getSectionEnd(part) } : section;
  });
}

export function moveSection(sections, index, at) {
  return changeSection(sections, index, { moved: at - sections[index].start });
}

export function addClips(sections, clips, duration, at = Infinity) {
  const parts = resolveSections(sections, duration);
  const placed = sections.map((section, index) => ({ ...section, moved: parts.find((part) => part.index === index).at - section.start }));
  let time = at;
  const added = clips.map((clip) => {
    const moved = placeSection(parts, clip.duration, Math.min(time, getSectionEnd(parts[parts.length - 1])));
    time = moved + clip.duration;
    parts.push({ at: moved, start: 0, end: clip.duration, speed: 1 });
    parts.sort((a, b) => a.at - b.at);
    return { start: 0, end: null, screen: clip.screen ?? null, moved, clip: clip.path, clipDuration: clip.duration };
  });
  return [...placed, ...added];
}

export function splitSection(sections, time, duration) {
  const parts = resolveSections(sections, duration);
  const { position, gap, source } = locateTime(parts, time);
  const part = parts[position];
  if (gap || time - part.at < MIN_SECTION_LENGTH || getSectionEnd(part) - time < MIN_SECTION_LENGTH) {
    return sections;
  }
  return sections.flatMap((section, index) => (
    index === part.index
      ? [{ ...section, end: source, moved: part.at - part.start }, { ...section, start: source, moved: time - source }]
      : [section]
  ));
}

function closeUp(sections, from, seconds) {
  return sections.map((section) => {
    const moved = section.moved ?? 0;
    return section.start + moved >= from ? { ...section, moved: moved - seconds } : section;
  });
}

export function setSectionSpeed(sections, index, speed, duration) {
  const parts = resolveSections(sections, duration);
  const position = parts.findIndex((part) => part.index === index);
  const part = parts[position];
  const next = parts[position + 1];
  const saved = getSectionEnd(part) - getSectionEnd({ ...part, speed });
  return changeSection(next ? closeUp(sections, next.at, saved) : sections, index, { speed });
}

export function deleteSection(sections, index, duration) {
  if (sections.length < 2) {
    return sections;
  }

  const parts = resolveSections(sections, duration);
  const position = parts.findIndex((part) => part.index === index);
  const part = parts[position];
  const next = parts[position + 1];
  const closed = position > 0 && next ? closeUp(sections, next.at, getSectionEnd(part) - part.at) : sections;
  const left = closed.filter((_section, i) => i !== index);
  return left.length === 1 ? [{ ...left[0], moved: 0 }] : left;
}

export function closeGap(sections, time, duration) {
  const parts = resolveSections(sections, duration);
  const { position, gap } = locateTime(parts, time);
  return gap ? closeUp(sections, parts[position].at, parts[position].at - getSectionEnd(parts[position - 1])) : sections;
}

const TOUCHING_SECONDS = 0.001;
export const FRAME_MIDDLE_SECONDS = 0.0001;
const DEFAULTS = { clip: null, screen: null, speed: 1, muted: false, crop: 0.5 };
const VERTICAL_RATIO = 9 / 16;
const MIN_SPEED = 0.1;
const MAX_SPEED = 10;

function getGap(section, next) {
  const gap = next.at - section.at - (section.end - section.start) / (section.speed ?? 1);
  return Math.abs(gap) < TOUCHING_SECONDS ? 0 : gap;
}

function isSameLook(a, b) {
  return a.clip?.path === b.clip?.path && a.screen?.path === b.screen?.path && a.speed === b.speed && a.muted === b.muted && a.crop === b.crop;
}

export function joinSections(sections) {
  const joined = [];
  for (const section of sections) {
    const next = { ...DEFAULTS, ...section, gap: 0 };
    const last = joined[joined.length - 1];
    if (last) {
      last.gap = getGap(last, next);
    }
    if (last && !last.gap && Math.abs(next.start - last.end) < TOUCHING_SECONDS && isSameLook(last, next)) {
      last.end = next.end;
    } else {
      joined.push(next);
    }
  }
  return joined;
}

export function getPartFrames({ start, end, at, speed = 1 }, fileRate, frameRate) {
  const firstFrame = Math.floor(start * fileRate + 0.001);
  const endFrame = Math.max(firstFrame + 1, Math.floor(end * fileRate + 0.001));
  const count = Math.max(1, Math.round(((endFrame - firstFrame) / fileRate / speed) * frameRate));
  const opening = at + (firstFrame / fileRate - start) / speed;
  const partEnd = at + (end - start) / speed;
  const getEdge = (index) => (index === 0 ? at : index === count ? partEnd : opening + index / frameRate);
  return {
    firstFrame,
    endFrame,
    count,
    getIndex: (time) => Math.max(0, Math.min(count - 1, Math.floor((time - opening) * frameRate + 0.001))),
    getMiddle: (index) => (getEdge(index) + getEdge(index + 1)) / 2,
  };
}

export function getFrameSize(sizes, vertical = false) {
  const { width, height } = sizes.reduce((largest, size) => (size.width * size.height > largest.width * largest.height ? size : largest));
  const even = (value) => Math.floor(value / 2) * 2;
  return vertical ? { width: even(Math.min(width, height * VERTICAL_RATIO)), height: even(Math.min(height, width / VERTICAL_RATIO)) } : { width: even(width), height: even(height) };
}

export function needsEncoding(sections, vertical = false, hasLayers = false) {
  const joined = joinSections(sections);
  return vertical || hasLayers || joined.length > 1 || joined[0].speed !== 1;
}

export function areValidSections(sections) {
  return (
    Array.isArray(sections) &&
    sections.length > 0 &&
    sections.every((section, index) => {
      const { start, end, at, clip, speed, crop } = { ...DEFAULTS, ...section };
      return (
        [start, end, at, speed, crop].every(Number.isFinite) &&
        (!clip || typeof clip.path === "string") &&
        start >= 0 &&
        end > start &&
        speed >= MIN_SPEED &&
        speed <= MAX_SPEED &&
        crop >= 0 &&
        crop <= 1 &&
        (index === 0 || getGap(sections[index - 1], section) >= 0)
      );
    })
  );
}

export function areLayersValid(layers) {
  return Array.isArray(layers) && layers.every(({ left, top, pngs, spans }) => (
    [left, top].every(Number.isInteger) &&
    Array.isArray(pngs) &&
    pngs.every((png) => png instanceof Uint8Array) &&
    Array.isArray(spans) &&
    spans.length > 0 &&
    spans.every(({ length, png }) => Number.isFinite(length) && length > 0 && Number.isInteger(png) && png >= 0 && png < pngs.length)
  ));
}

const TOUCHING_SECONDS = 0.001;
const DEFAULTS = { screen: null, speed: 1, muted: false, crop: 0.5 };
const VERTICAL_RATIO = 9 / 16;
const MIN_SPEED = 0.1;
const MAX_SPEED = 10;

function getGap(section, next) {
  const gap = next.at - section.at - (section.end - section.start) / (section.speed ?? 1);
  return Math.abs(gap) < TOUCHING_SECONDS ? 0 : gap;
}

function isSameLook(a, b) {
  return a.screen?.path === b.screen?.path && a.speed === b.speed && a.muted === b.muted && a.crop === b.crop;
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

export function getFrameSize(sizes, vertical = false) {
  const { width, height } = sizes.reduce((largest, size) => (size.width * size.height > largest.width * largest.height ? size : largest));
  const even = (value) => Math.floor(value / 2) * 2;
  return vertical ? { width: even(Math.min(width, height * VERTICAL_RATIO)), height: even(Math.min(height, width / VERTICAL_RATIO)) } : { width: even(width), height: even(height) };
}

export function needsEncoding(sections, vertical = false, hasPictures = false) {
  const joined = joinSections(sections);
  return vertical || hasPictures || joined.length > 1 || joined[0].speed !== 1;
}

export function areValidSections(sections) {
  return (
    Array.isArray(sections) &&
    sections.length > 0 &&
    sections.every((section, index) => {
      const { start, end, at, speed, crop } = { ...DEFAULTS, ...section };
      return (
        [start, end, at, speed, crop].every(Number.isFinite) &&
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

export function arePicturesValid(pictures) {
  return Array.isArray(pictures) && pictures.every(({ length, png }) => Number.isFinite(length) && length > 0 && png instanceof Uint8Array);
}

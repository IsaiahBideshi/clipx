const MIN_RULER_LABEL_GAP = 70;
const HANDLE_WIDTH = 10;
const MIN_MOVE_WIDTH = 12;

const RULER_STEPS = [
  { step: 0.5, minor: 0.1 },
  { step: 1, minor: 0.2 },
  { step: 2, minor: 0.5 },
  { step: 5, minor: 1 },
  { step: 10, minor: 2 },
  { step: 15, minor: 5 },
  { step: 30, minor: 5 },
  { step: 60, minor: 10 },
  { step: 120, minor: 30 },
  { step: 300, minor: 60 },
  { step: 600, minor: 120 },
  { step: 1800, minor: 300 },
  { step: 3600, minor: 600 },
];

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function formatTimecode(seconds, showTenths = true) {
  const tenths = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 10) : 0;
  const total = Math.floor(tenths / 10);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const time = `${hours ? `${hours}:${String(minutes).padStart(2, "0")}` : minutes}:${String(total % 60).padStart(2, "0")}`;
  return showTenths ? `${time}.${tenths % 10}` : time;
}

export function getRulerStep(pixelsPerSecond) {
  return RULER_STEPS.find(({ step }) => step * pixelsPerSecond >= MIN_RULER_LABEL_GAP) || RULER_STEPS[RULER_STEPS.length - 1];
}

export function getRulerTicks({ step, minor }, from, to) {
  const ticksPerStep = Math.round(step / minor);
  const ticks = [];
  for (let index = Math.max(0, Math.floor(from / minor)); index * minor <= to; index += 1) {
    ticks.push({ time: index * minor, major: index % ticksPerStep === 0 });
  }
  return ticks;
}

export function snapTime(time, targets, distance) {
  let snapped = time;
  let closest = distance;
  for (const target of targets) {
    const gap = Math.abs(target - time);
    if (gap <= closest) {
      snapped = target;
      closest = gap;
    }
  }
  return snapped;
}

export function placeTrimLabels(startX, endX, labelWidth, width) {
  const half = labelWidth / 2;
  const start = clamp(startX - half, 0, Math.max(0, width - labelWidth));
  const end = clamp(endX - half, 0, Math.max(0, width - labelWidth));
  if (end - start >= labelWidth) {
    return { start, end };
  }

  const spread = clamp((start + end - labelWidth) / 2, 0, Math.max(0, width - labelWidth * 2));
  return { start: spread, end: spread + labelWidth };
}

export function placeCutLabels(positions, trimLabels, labelWidth) {
  const placed = [];
  let previous = trimLabels.start;
  positions.forEach((x, index) => {
    const left = x - labelWidth / 2;
    if (left - previous >= labelWidth && trimLabels.end - left >= labelWidth) {
      placed.push({ index, left });
      previous = left;
    }
  });
  return placed;
}

export function placeGrabArea(left, length, width) {
  if (length >= HANDLE_WIDTH * 2 + MIN_MOVE_WIDTH) {
    return null;
  }

  const grabWidth = Math.max(length, MIN_MOVE_WIDTH) + HANDLE_WIDTH * 2;
  return { left: clamp(left + (length - grabWidth) / 2, 0, Math.max(0, width - grabWidth)) - left, width: grabWidth };
}

export function getFrameStep(time, direction, frameRate) {
  const frame = Math.floor(time * frameRate + 0.001);
  return (frame + direction + 0.5) / frameRate;
}

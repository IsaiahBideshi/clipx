import { FRAME_MIDDLE_SECONDS } from "./clipSections.js";

const EFFECTS = ["zoom", "blur", "shake", "flash", "gray"];
const EASE_SECONDS = 0.35;
const MAX_BLUR = 0.06;
const MAX_SHAKE = 0.05;
const SHAKE_WAVES = {
  left: [{ share: 0.6, speed: 46, phase: 0 }, { share: 0.4, speed: 75, phase: 1 }],
  top: [{ share: 0.6, speed: 55, phase: 2 }, { share: 0.4, speed: 82, phase: 0 }],
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function areEffectsValid(effects) {
  return Array.isArray(effects) && effects.every((item) => {
    const { effect, at, length, x = 0.5, y = 0.5, size = 1, width = 1, height = 1, strength = 0 } = item ?? {};
    return (
      EFFECTS.includes(effect) &&
      [at, length, x, y, size, width, height, strength].every(Number.isFinite) &&
      length > 0 &&
      [x, y].every((place) => place >= 0 && place <= 1) &&
      [size, width, height].every((share) => share > 0 && share <= 1) &&
      strength >= 0 &&
      strength <= 100
    );
  });
}

export function isView({ effect }) {
  return effect === "zoom" || effect === "shake";
}

export function getEffectBox({ x, y, size, width = size, height = size }) {
  return { left: clamp(x - width / 2, 0, 1 - width), top: clamp(y - height / 2, 0, 1 - height), width, height };
}

export function getPixelArea(box, frame) {
  const getEdges = (from, size, length) => [
    clamp(Math.floor((from * length) / 2) * 2, 0, length - 2),
    clamp(Math.ceil(((from + size) * length) / 2) * 2, 2, length),
  ];
  const [left, right] = getEdges(box.left, box.width, frame.width);
  const [top, bottom] = getEdges(box.top, box.height, frame.height);
  return { left, top, width: right - left, height: bottom - top };
}

export function getBlurRadius({ strength }, { width, height }) {
  return Math.max(1, (strength / 100) * MAX_BLUR * Math.min(width, height));
}

export function getBlockSize(item, frame) {
  return Math.max(2, Math.round(getBlurRadius(item, frame)) * 2);
}

function getZoomProgress({ move, length }, time) {
  if (move === "instant") {
    return 1;
  }
  if (move === "slow") {
    return clamp(time / length, 0, 1);
  }
  const ease = Math.min(EASE_SECONDS, length / 2);
  const progress = clamp(Math.min(time, length - time) / ease, 0, 1);
  return progress * progress * (3 - 2 * progress);
}

export function getView(item, time) {
  if (item.effect === "shake") {
    const reach = (item.strength / 100) * MAX_SHAKE;
    const swing = (waves) => reach * (1 + waves.reduce((total, { share, speed, phase }) => total + share * Math.sin(speed * time + phase), 0));
    return { left: swing(SHAKE_WAVES.left), top: swing(SHAKE_WAVES.top), size: 1 - 2 * reach };
  }

  const box = getEffectBox(item);
  const progress = getZoomProgress(item, time);
  return { left: box.left * progress, top: box.top * progress, size: 1 - (1 - box.width) * progress };
}

function buildView(item, time) {
  if (item.effect === "shake") {
    const reach = (item.strength / 100) * MAX_SHAKE;
    const swing = (waves) => `${reach}*(1+${waves.map(({ share, speed, phase }) => `${share}*sin(${speed}*${time}+${phase})`).join("+")})`;
    return { left: swing(SHAKE_WAVES.left), top: swing(SHAKE_WAVES.top), size: `${1 - 2 * reach}` };
  }

  const { move, length } = item;
  const box = getEffectBox(item);
  const ease = Math.min(EASE_SECONDS, length / 2);
  const progress = {
    instant: "1",
    slow: `clip(${time}/${length},0,1)`,
  }[move] ?? `st(0,clip(min(${time},${length}-${time})/${ease},0,1))*ld(0)*(3-2*ld(0))`;
  return { left: `${box.left}*${progress}`, top: `${box.top}*${progress}`, size: `(1-${1 - box.width}*${progress})` };
}

function buildViewFilter(item, time) {
  const { left, top, size } = buildView(item, time);
  const corners = [
    `x0='W*${left}'`, `x1='W*(${left}+${size})'`, `x2='W*${left}'`, `x3='W*(${left}+${size})'`,
    `y0='H*${top}'`, `y1='H*${top}'`, `y2='H*(${top}+${size})'`, `y3='H*(${top}+${size})'`,
  ];
  return `perspective=${corners.join(":")}:eval=frame:interpolation=cubic`;
}

function buildBlur(item, frame, enable) {
  const area = getPixelArea(getEffectBox(item), frame);
  const radius = getBlurRadius(item, frame);
  if (item.look === "pixels") {
    const block = getBlockSize(item, frame);
    return { area, chain: `crop=${area.width}:${area.height}:${area.left}:${area.top},pixelize=w=${block}:h=${block}:${enable}` };
  }

  const reach = Math.ceil(radius * 1.5) * 2;
  const [left, top] = [Math.max(0, area.left - reach), Math.max(0, area.top - reach)];
  const width = Math.min(frame.width, area.left + area.width + reach) - left;
  const height = Math.min(frame.height, area.top + area.height + reach) - top;
  return {
    area,
    chain: `crop=${width}:${height}:${left}:${top},gblur=sigma=${radius.toFixed(3)}:steps=3:${enable},crop=${area.width}:${area.height}:${area.left - left}:${area.top - top}`,
  };
}

function findFrames({ at, length }, frameTimes) {
  const isBefore = (time) => (frameTime) => frameTime < time - FRAME_MIDDLE_SECONDS;
  const first = frameTimes.filter(isBefore(at)).length;
  return { first, count: frameTimes.filter(isBefore(at + length)).length - first };
}

export function sortEffects(effects) {
  const order = ({ effect }) => ["blur", "zoom", "shake", "gray", "flash"].indexOf(effect);
  return [...effects].sort((a, b) => order(a) - order(b));
}

export function buildEffectFilters(effects, { frame, frameTimes, frameRate, exactRate }, input, output) {
  const shown = sortEffects(effects)
    .map((item) => ({ item, ...findFrames(item, frameTimes) }))
    .filter(({ count }) => count > 0);
  const getLabel = (index) => (index === 0 ? input : index === shown.length ? output : `[effect${index}]`);
  if (!shown.length) {
    return [`${input}null${output}`];
  }

  return shown.flatMap(({ item, first, count }, index) => {
    const enable = `enable='between(n,${first},${first + count - 1})'`;
    const [from, to] = [getLabel(index), getLabel(index + 1)];
    const passed = frameTimes[first] - item.at;
    if (item.effect === "gray") {
      return [`${from}hue=s=0:${enable}${to}`];
    }
    if (item.effect === "flash") {
      const start = (first - 0.25) / frameRate;
      return [
        `color=white:size=${frame.width}x${frame.height}:rate=${exactRate}:duration=${((count + 1) / frameRate).toFixed(6)},format=yuva420p,settb=AVTB,setpts=PTS+${passed.toFixed(6)}/TB,fade=t=out:st=0:d=${item.length.toFixed(6)}:alpha=1,setpts=PTS+${(start - passed).toFixed(6)}/TB[flash${index}]`,
        `${from}[flash${index}]overlay=eof_action=pass${to}`,
      ];
    }
    if (item.effect === "blur") {
      const { area, chain } = buildBlur(item, frame, enable);
      return [
        `${from}split[whole${index}][area${index}]`,
        `[area${index}]${chain}[blurred${index}]`,
        `[whole${index}][blurred${index}]overlay=${area.left}:${area.top}:${enable}${to}`,
      ];
    }
    const time = `((in-${first + 1})/${frameRate}+${passed.toFixed(6)})`;
    return [`${from}${buildViewFilter(item, time)}:${enable}${to}`];
  });
}

import { getBlurRadius, getEffectBox, getView, isView, sortEffects } from "../../electron/utils/clipEffects.js";
import { isInClip } from "./sections.js";

export const ZOOM_SIZES = [0.2, 0.9];
export const NEW_EFFECTS = {
  zoom: { name: "Zoom in", seconds: 2, x: 0.5, y: 0.5, size: 0.5, move: "smooth" },
  blur: { name: "Blur", seconds: 3, x: 0.5, y: 0.5, width: 0.3, height: 0.3, look: "blur", strength: 40 },
  shake: { name: "Shake", seconds: 0.6, strength: 40 },
  flash: { name: "Flash", seconds: 0.4 },
  gray: { name: "Black and white", seconds: 3 },
};

let small = null;

export function getSavedEffects(texts, sections) {
  return texts.filter((item) => item.kind === "effect" && isInClip(item, sections)).map(({ kind: _kind, name: _name, ...effect }) => effect);
}

export function placePicture({ videoWidth, videoHeight }, frame, crop, vertical) {
  const [across, down] = [frame.width / videoWidth, frame.height / videoHeight];
  const scale = vertical ? Math.max(across, down) : Math.min(across, down);
  const [width, height] = [(videoWidth * scale) / frame.width, (videoHeight * scale) / frame.height];
  return { left: (1 - width) * crop, top: (1 - height) / 2, width, height };
}

function drawBlur(context, item, drawPicture, zoom) {
  const { width, height } = context.canvas;
  const box = getEffectBox(item);
  const radius = getBlurRadius(item, { width, height });
  const [blockWidth, blockHeight] = [(2 * radius) / width, (2 * radius) / height];
  small ??= document.createElement("canvas");
  small.width = Math.max(1, Math.ceil(box.width / blockWidth));
  small.height = Math.max(1, Math.ceil(box.height / blockHeight));
  const smallContext = small.getContext("2d");
  smallContext.imageSmoothingQuality = "high";
  smallContext.setTransform(1 / blockWidth, 0, 0, 1 / blockHeight, -box.left / blockWidth, -box.top / blockHeight);
  drawPicture(smallContext);

  context.save();
  context.beginPath();
  context.rect(box.left, box.top, box.width, box.height);
  context.clip();
  context.imageSmoothingEnabled = item.look !== "pixels";
  context.drawImage(small, box.left, box.top, small.width * blockWidth, small.height * blockHeight);
  if (item.look !== "pixels") {
    context.filter = `blur(${radius * zoom}px)`;
    drawPicture(context);
  }
  context.restore();
}

export function drawEffects(canvas, effects, { element, crop, vertical, gap }, frame, time) {
  canvas.hidden = !effects.length;
  if (!effects.length || (!gap && !(element?.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA))) {
    return;
  }

  const { width, height } = canvas;
  const context = canvas.getContext("2d");
  const sorted = sortEffects(effects);
  const view = sorted.filter(isView).reduce((outer, item) => {
    const inner = getView(item, time - item.at);
    return { left: outer.left + inner.left * outer.size, top: outer.top + inner.top * outer.size, size: outer.size * inner.size };
  }, { left: 0, top: 0, size: 1 });
  const zoom = 1 / view.size;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = "#000000";
  context.fillRect(0, 0, width, height);

  if (!gap) {
    const place = placePicture(element, frame, crop, vertical);
    const drawPicture = (target) => target.drawImage(element, place.left, place.top, place.width, place.height);
    context.setTransform(width * zoom, 0, 0, height * zoom, -view.left * width * zoom, -view.top * height * zoom);
    drawPicture(context);
    sorted.filter(({ effect }) => effect === "blur").forEach((item) => drawBlur(context, item, drawPicture, zoom));
    context.setTransform(1, 0, 0, 1, 0, 0);
  }
  for (const { at, length } of sorted.filter(({ effect }) => effect === "flash")) {
    context.fillStyle = `rgba(255, 255, 255, ${1 - (time - at) / length})`;
    context.fillRect(0, 0, width, height);
  }
  canvas.style.filter = sorted.some(({ effect }) => effect === "gray") ? "grayscale(1)" : "";
}

import { getBlockSize, getBlurRadius, getEffectBox, getPixelArea, getView, isView, sortEffects } from "../../electron/utils/clipEffects.js";
import { isInClip } from "./sections.js";

export const ZOOM_SIZES = [0.2, 1 / 1.1];
export const BLUR_SIZES = [0.03, 1];
export const NEW_EFFECTS = {
  zoom: { name: "Zoom in", seconds: 2, x: 0.5, y: 0.5, size: 0.5, move: "smooth" },
  blur: { name: "Blur", seconds: 3, x: 0.5, y: 0.5, width: 0.3, height: 0.3, look: "blur", strength: 40 },
  shake: { name: "Shake", seconds: 0.6, strength: 40 },
  flash: { name: "Flash", seconds: 0.4 },
  gray: { name: "Black and white", seconds: 3 },
};

const spares = {};

export function getSavedEffects(texts, sections) {
  return texts.filter((item) => item.kind === "effect" && isInClip(item, sections)).map(({ kind: _kind, name: _name, ...effect }) => effect);
}

export function placePicture({ videoWidth, videoHeight }, frame, crop, vertical) {
  const [across, down] = [frame.width / videoWidth, frame.height / videoHeight];
  const scale = vertical ? Math.max(across, down) : Math.min(across, down);
  const [width, height] = [(videoWidth * scale) / frame.width, (videoHeight * scale) / frame.height];
  return { left: (1 - width) * crop, top: (1 - height) / 2, width, height };
}

function useSpare(name, width, height) {
  const canvas = (spares[name] ??= document.createElement("canvas"));
  Object.assign(canvas, { width, height });
  return canvas.getContext("2d");
}

function drawBlur(picture, item) {
  const { canvas } = picture;
  const { left, top, width, height } = getPixelArea(getEffectBox(item), canvas);
  const block = getBlockSize(item, canvas);
  const small = useSpare("small", Math.ceil(width / block), Math.ceil(height / block));
  small.imageSmoothingQuality = "high";
  small.drawImage(canvas, left, top, width, height, 0, 0, small.canvas.width, small.canvas.height);
  small.drawImage(canvas, left, top, width, height, 0, 0, width / block, height / block);

  const box = useSpare("box", width, height);
  box.imageSmoothingEnabled = item.look !== "pixels";
  box.drawImage(small.canvas, 0, 0, small.canvas.width * block, small.canvas.height * block);
  if (item.look !== "pixels") {
    box.filter = `blur(${getBlurRadius(item, canvas)}px)`;
    box.drawImage(canvas, -left, -top);
  }
  picture.drawImage(box.canvas, left, top);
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
    const blurs = sorted.filter(({ effect }) => effect === "blur");
    context.setTransform(width * zoom, 0, 0, height * zoom, -view.left * width * zoom, -view.top * height * zoom);
    if (blurs.length) {
      const picture = useSpare("picture", frame.width, frame.height);
      picture.fillRect(0, 0, frame.width, frame.height);
      picture.drawImage(element, place.left * frame.width, place.top * frame.height, place.width * frame.width, place.height * frame.height);
      blurs.forEach((item) => drawBlur(picture, item));
      context.drawImage(picture.canvas, 0, 0, 1, 1);
    } else {
      context.drawImage(element, place.left, place.top, place.width, place.height);
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
  }
  for (const { at, length } of sorted.filter(({ effect }) => effect === "flash")) {
    context.fillStyle = `rgba(255, 255, 255, ${1 - (time - at) / length})`;
    context.fillRect(0, 0, width, height);
  }
  canvas.style.filter = sorted.some(({ effect }) => effect === "gray") ? "grayscale(1)" : "";
}

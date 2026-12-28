import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isView } from "../../electron/utils/clipEffects.js";
import { drawEffects, ZOOM_SIZES } from "../lib/effects.js";
import { locateFrame, useImages } from "../lib/images.js";
import { drawTexts, getTextBox, getVisibleTexts, TEXT_SIZES } from "../lib/texts.js";
import { clamp, snapTime } from "../lib/timeline.js";
import "./textlayer.css";

const DRAG_START_PIXELS = 4;
const SNAP_PIXELS = 8;
const MIN_BLUR_SIZE = 0.03;
const CORNERS = [[1, 1], [0, 1], [1, 0], [0, 0]];

export default function TextLayer({ texts, frame, currentTime, getTime, getPicture, selected = null, onSelect, onMove, onEdit }) {
  const layerRef = useRef(null);
  const canvasRef = useRef(null);
  const effectsRef = useRef(null);
  const dragRef = useRef(null);
  const images = useImages(texts);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [shown, setShown] = useState("");
  const ratio = frame.width / frame.height;
  const visible = shown
    .split(" ")
    .map((entry) => entry.split(":").map(Number))
    .filter(([index]) => shown && texts[index])
    .map(([index, frameIndex]) => ({ index, item: texts[index], image: images[texts[index].src], frameIndex }));

  useEffect(() => {
    const parent = layerRef.current.parentElement;
    const observer = new ResizeObserver(() => {
      const width = Math.min(parent.clientWidth, parent.clientHeight * ratio);
      setSize({ width, height: width / ratio });
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [ratio]);

  useLayoutEffect(() => {
    let request = 0;
    function update() {
      const time = getTime() ?? currentTime;
      const picture = getPicture();
      const showing = getVisibleTexts(texts, time);
      const editing = picture.paused && texts[selected]?.kind === "effect";
      const effects = showing.filter((item) => item.kind === "effect" && !(editing && isView(item)));
      const moved = effects.some(isView);
      const canvas = effectsRef.current;
      const [width, height] = [size.width, size.height].map((length) => Math.max(1, Math.round(length * window.devicePixelRatio)));
      if (canvas.width !== width || canvas.height !== height) {
        Object.assign(canvas, { width, height });
      }
      drawEffects(canvas, effects, picture, frame, time);
      const hasBox = (item) => (item.effect === "blur" && !moved) || (item.effect === "zoom" && editing && item === texts[selected]);
      setShown(showing.filter((item) => item.kind !== "effect" || hasBox(item)).map((item) => {
        const frames = images[item.src]?.frames;
        return `${texts.indexOf(item)}:${frames ? locateFrame(frames, time - item.at).index : 0}`;
      }).join(" "));
      request = requestAnimationFrame(update);
    }

    update();
    return () => cancelAnimationFrame(request);
  }, [texts, images, getTime, getPicture, currentTime, selected, size, ratio]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    canvas.width = Math.round(size.width * window.devicePixelRatio);
    canvas.height = Math.round(size.height * window.devicePixelRatio);
    drawTexts(canvas, visible.filter(({ item }) => item.kind !== "effect").map(({ item, image, frameIndex }) => ({ ...item, picture: image?.frames?.[frameIndex]?.picture })), frame);
  }, [texts, images, shown, size, ratio]);

  function startDrag(e, { index, item }, box) {
    if (e.button !== 0) {
      return;
    }

    const layer = layerRef.current.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const middle = [layer.left + x * layer.width, layer.top + y * layer.height];
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      x,
      y,
      middle,
      box,
      corner: e.target.dataset.corner?.split(",").map(Number),
      size: item.size,
      reach: Math.hypot(e.clientX - middle[0], e.clientY - middle[1]),
      moving: false,
    };
    onSelect(index);
  }

  function handleDrag(e, { index, item }) {
    const drag = dragRef.current;
    const moved = drag && [e.clientX - drag.startX, e.clientY - drag.startY];
    if (!drag || (!drag.moving && Math.hypot(...moved) < DRAG_START_PIXELS)) {
      return;
    }

    drag.moving = true;
    if (drag.corner) {
      if (item.effect === "blur") {
        const stretch = (from, length, side, change) => {
          const fixed = from + (1 - side) * length;
          const direction = side ? 1 : -1;
          const next = clamp(length + direction * change, MIN_BLUR_SIZE, side ? 1 - fixed : fixed);
          return [fixed + (direction * next) / 2, next];
        };
        const [x, width] = stretch(drag.box.left, drag.box.width, drag.corner[0], moved[0] / size.width);
        const [y, height] = stretch(drag.box.top, drag.box.height, drag.corner[1], moved[1] / size.height);
        onMove(index, { x, y, width, height });
        return;
      }
      const reach = Math.hypot(e.clientX - drag.middle[0], e.clientY - drag.middle[1]);
      onMove(index, { size: clamp((drag.size * reach) / drag.reach, ...(TEXT_SIZES[item.kind] ?? ZOOM_SIZES)) });
      return;
    }
    const place = (start, pixels, length) => clamp(snapTime(start + pixels / length, [0.5], SNAP_PIXELS / length), 0, 1);
    onMove(index, { x: place(drag.x, moved[0], size.width), y: place(drag.y, moved[1], size.height) });
  }

  function endDrag() {
    dragRef.current = null;
  }

  return (
    <div ref={layerRef} className="text-layer" style={size}>
      <canvas ref={effectsRef} hidden />
      <canvas ref={canvasRef} />
      {onSelect && size.width > 0 && visible.map((entry) => {
        const { index, item, image } = entry;
        const box = getTextBox(item, frame);
        return (
          <div
            key={index}
            className={`text-layer-box ${index === selected ? "text-layer-box--selected" : ""}`}
            style={{ left: `${box.left * 100}%`, top: `${box.top * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }}
            title={item.text === undefined ? "Drag to move" : "Drag to move, double-click to edit"}
            onPointerDown={(e) => startDrag(e, entry, box)}
            onPointerMove={(e) => handleDrag(e, entry)}
            onPointerUp={endDrag}
            onLostPointerCapture={endDrag}
            onDoubleClick={onEdit}
          >
            {image?.failed && <p className="text-layer-failed">Couldn't load this image</p>}
            {index === selected && CORNERS.slice(0, item.kind === "effect" ? 4 : 1).map((corner) => (
              <div key={corner} className="text-layer-corner" data-corner={corner} title="Drag to resize" />
            ))}
          </div>
        );
      })}
    </div>
  );
}

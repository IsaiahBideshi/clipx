import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { locateFrame, useImages } from "../lib/images.js";
import { drawTexts, getTextBox, getVisibleTexts, TEXT_SIZES } from "../lib/texts.js";
import { clamp, snapTime } from "../lib/timeline.js";
import "./textlayer.css";

const DRAG_START_PIXELS = 4;
const SNAP_PIXELS = 8;

export default function TextLayer({ texts, frame, currentTime, getTime, selected = null, onSelect, onMove, onEdit }) {
  const layerRef = useRef(null);
  const canvasRef = useRef(null);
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
      setShown(getVisibleTexts(texts, time).map((item) => {
        const frames = images[item.src]?.frames;
        return `${texts.indexOf(item)}:${frames ? locateFrame(frames, time - item.at).index : 0}`;
      }).join(" "));
      request = requestAnimationFrame(update);
    }

    update();
    return () => cancelAnimationFrame(request);
  }, [texts, images, getTime, currentTime]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    canvas.width = Math.round(size.width * window.devicePixelRatio);
    canvas.height = Math.round(size.height * window.devicePixelRatio);
    drawTexts(canvas, visible.map(({ item, image, frameIndex }) => ({ ...item, picture: image?.frames?.[frameIndex]?.picture })), frame);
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
      resizing: e.target !== e.currentTarget,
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
    if (drag.resizing) {
      const reach = Math.hypot(e.clientX - drag.middle[0], e.clientY - drag.middle[1]);
      onMove(index, { size: clamp((drag.size * reach) / drag.reach, ...TEXT_SIZES[item.kind]) });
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
      <canvas ref={canvasRef} />
      {onSelect && size.width > 0 && visible.map((entry) => {
        const { index, item, image } = entry;
        const box = getTextBox(item, frame);
        return (
          <div
            key={index}
            className={`text-layer-box ${index === selected ? "text-layer-box--selected" : ""}`}
            style={{ left: `${box.left * 100}%`, top: `${box.top * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }}
            title={item.kind === "image" ? "Drag to move" : "Drag to move, double-click to edit"}
            onPointerDown={(e) => startDrag(e, entry, box)}
            onPointerMove={(e) => handleDrag(e, entry)}
            onPointerUp={endDrag}
            onLostPointerCapture={endDrag}
            onDoubleClick={onEdit}
          >
            {image?.failed && <p className="text-layer-failed">Couldn't load this image</p>}
            {index === selected && <div className="text-layer-corner" title="Drag to resize" />}
          </div>
        );
      })}
    </div>
  );
}

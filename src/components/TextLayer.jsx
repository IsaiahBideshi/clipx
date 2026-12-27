import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { drawTexts, getTextBox, getVisibleTexts } from "../lib/texts.js";
import { clamp, snapTime } from "../lib/timeline.js";
import "./textlayer.css";

const DRAG_START_PIXELS = 4;
const SNAP_PIXELS = 8;

export default function TextLayer({ texts, frame, currentTime, getTime, selected = null, onSelect, onMove, onEdit }) {
  const layerRef = useRef(null);
  const canvasRef = useRef(null);
  const dragRef = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [shown, setShown] = useState("");
  const ratio = frame.width / frame.height;
  const visible = shown.split(",").map(Number).filter((index) => shown && texts[index]);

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
      setShown(getVisibleTexts(texts, getTime() ?? currentTime).map((item) => texts.indexOf(item)).join());
      request = requestAnimationFrame(update);
    }

    update();
    return () => cancelAnimationFrame(request);
  }, [texts, getTime, currentTime]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    canvas.width = Math.round(size.width * window.devicePixelRatio);
    canvas.height = Math.round(size.height * window.devicePixelRatio);
    drawTexts(canvas, visible.map((index) => texts[index]), frame);
  }, [texts, shown, size, ratio]);

  function startDrag(e, index, box) {
    if (e.button !== 0) {
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, x: box.left + box.width / 2, y: box.top + box.height / 2, moving: false };
    onSelect(index);
  }

  function handleDrag(e, index) {
    const drag = dragRef.current;
    const moved = drag && [e.clientX - drag.startX, e.clientY - drag.startY];
    if (!drag || (!drag.moving && Math.hypot(...moved) < DRAG_START_PIXELS)) {
      return;
    }

    drag.moving = true;
    const place = (start, pixels, length) => clamp(snapTime(start + pixels / length, [0.5], SNAP_PIXELS / length), 0, 1);
    onMove(index, { x: place(drag.x, moved[0], size.width), y: place(drag.y, moved[1], size.height) });
  }

  function endDrag() {
    dragRef.current = null;
  }

  return (
    <div ref={layerRef} className="text-layer" style={size}>
      <canvas ref={canvasRef} />
      {onSelect && size.width > 0 && visible.map((index) => {
        const box = getTextBox(texts[index], frame);
        return (
          <div
            key={index}
            className={`text-layer-box ${index === selected ? "text-layer-box--selected" : ""}`}
            style={{ left: `${box.left * 100}%`, top: `${box.top * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }}
            title="Drag to move, double-click to edit"
            onPointerDown={(e) => startDrag(e, index, box)}
            onPointerMove={(e) => handleDrag(e, index)}
            onPointerUp={endDrag}
            onLostPointerCapture={endDrag}
            onDoubleClick={onEdit}
          />
        );
      })}
    </div>
  );
}

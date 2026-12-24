import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton, Slider, Tooltip } from "@mui/material";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import { clamp, formatTimecode, getRulerStep, getRulerTicks, placeTrimLabels, snapTime } from "../lib/timeline.js";
import "./editortimeline.css";

const MINIMUM_CLIP_LENGTH = 3;
const MAX_PIXELS_PER_SECOND = 200;
const ZOOM_STEP = 1.5;
const SNAP_PIXELS = 8;
const LABEL_WIDTH = 64;
const SCRUB_END_GAP = 0.01;

function Playhead({ currentTime, getTime, scale, width, scrollRef, dragRef }) {
  const [time, setTime] = useState(currentTime);
  const lastTimeRef = useRef(currentTime);

  useEffect(() => {
    if (!getTime) {
      setTime(currentTime);
      return undefined;
    }

    let frame = 0;
    function update() {
      setTime(getTime() ?? currentTime);
      frame = requestAnimationFrame(update);
    }

    update();
    return () => cancelAnimationFrame(frame);
  }, [getTime, currentTime]);

  useEffect(() => {
    const node = scrollRef.current;
    const isVisible = (x) => x >= node.scrollLeft && x <= node.scrollLeft + node.clientWidth;
    if (!dragRef.current && isVisible(lastTimeRef.current * scale) && !isVisible(time * scale)) {
      node.scrollLeft = time * scale - node.clientWidth * 0.1;
    }
    lastTimeRef.current = time;
  }, [time]);

  const x = clamp(time * scale, 0, width);
  return (
    <>
      <div className="timeline-playhead" style={{ transform: `translateX(${x}px)` }} />
      <div
        className="timeline-playhead-time"
        style={{ width: LABEL_WIDTH, transform: `translateX(${clamp(x - LABEL_WIDTH / 2, 0, Math.max(0, width - LABEL_WIDTH))}px)` }}
      >
        {formatTimecode(time)}
      </div>
    </>
  );
}

export default function EditorTimeline({ duration, currentTime, inPoint, outPoint, onSeek, onSetIn, onSetOut, getTime }) {
  const scrollRef = useRef(null);
  const contentRef = useRef(null);
  const dragRef = useRef(null);
  const anchorRef = useRef(null);
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState({ left: 0, width: 0 });

  const fitScale = duration ? view.width / duration : 0;
  const maxZoom = fitScale ? Math.max(1, MAX_PIXELS_PER_SECOND / fitScale) : 1;
  const currentZoom = Math.min(zoom, maxZoom);
  const scale = fitScale * currentZoom;
  const width = duration * scale;
  const rulerStep = getRulerStep(scale);
  const ticks = scale ? getRulerTicks(rulerStep, view.left / scale, Math.min(duration, (view.left + view.width) / scale)) : [];
  const labels = placeTrimLabels(inPoint * scale, outPoint * scale, LABEL_WIDTH, width);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) {
      return undefined;
    }

    const observer = new ResizeObserver(() => setView({ left: node.scrollLeft, width: node.clientWidth }));
    observer.observe(node);
    return () => observer.disconnect();
  }, [Boolean(duration)]);

  useLayoutEffect(() => {
    if (anchorRef.current) {
      scrollRef.current.scrollLeft = anchorRef.current.time * scale - anchorRef.current.x;
      anchorRef.current = null;
    }
  }, [scale]);

  useEffect(() => {
    if (currentTime >= outPoint) {
      onSeek(inPoint);
    }
  }, [currentTime]);

  function zoomTo(nextZoom, clientX = null) {
    const node = scrollRef.current;
    const x = clientX === null
      ? clamp(currentTime * scale - node.scrollLeft, 0, view.width)
      : clientX - node.getBoundingClientRect().left;
    const clampedZoom = clamp(nextZoom, 1, maxZoom);
    if (clampedZoom !== currentZoom) {
      anchorRef.current = { time: (node.scrollLeft + x) / scale, x };
    }
    setZoom(clampedZoom);
  }

  function getPointerTime(e) {
    const visible = scrollRef.current.getBoundingClientRect();
    const x = clamp(e.clientX, visible.left, visible.right);
    return clamp((x - contentRef.current.getBoundingClientRect().left) / scale, 0, duration);
  }

  function scrub(time) {
    onSeek(clamp(time, inPoint, Math.max(inPoint, outPoint - SCRUB_END_GAP)));
  }

  function startDrag(e, type) {
    if (e.button !== 0) {
      return;
    }

    e.stopPropagation();
    contentRef.current.setPointerCapture(e.pointerId);
    const time = getPointerTime(e);
    if (type === "playhead") {
      dragRef.current = { type };
      scrub(time);
      return;
    }

    const point = type === "in" ? inPoint : outPoint;
    const playhead = getTime?.() ?? currentTime;
    const canSnap = Math.abs(playhead - point) * scale > SNAP_PIXELS;
    dragRef.current = { type, offset: time - point, snapTargets: canSnap ? [playhead] : [] };
  }

  function handleDrag(e) {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }

    const visible = scrollRef.current.getBoundingClientRect();
    scrollRef.current.scrollLeft += (e.clientX - clamp(e.clientX, visible.left, visible.right)) / 4;

    const time = getPointerTime(e);
    if (drag.type === "playhead") {
      scrub(time);
      return;
    }

    const point = snapTime(time - drag.offset, drag.snapTargets, SNAP_PIXELS / scale);
    if (drag.type === "in") {
      const safe = clamp(point, 0, Math.max(0, outPoint - MINIMUM_CLIP_LENGTH));
      onSetIn(safe);
      onSeek(safe);
    } else {
      onSetOut(clamp(point, Math.min(duration, inPoint + MINIMUM_CLIP_LENGTH), duration));
    }
  }

  function endDrag() {
    dragRef.current = null;
  }

  if (!duration) return null;

  return (
    <div className="timeline">
      <div className="timeline-toolbar">
        <span className="timeline-length">Length {formatTimecode(outPoint - inPoint)}</span>
        <div className="timeline-zoom">
          <Tooltip title="Zoom out (Ctrl + scroll)">
            <span>
              <IconButton size="small" aria-label="Zoom out" disabled={currentZoom <= 1} onClick={() => zoomTo(currentZoom / ZOOM_STEP)}>
                <ZoomOutIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Slider
            size="small"
            min={0}
            max={1}
            step={0.01}
            value={maxZoom > 1 ? Math.log(currentZoom) / Math.log(maxZoom) : 0}
            disabled={maxZoom <= 1}
            aria-label="Timeline zoom"
            onChange={(_event, value) => zoomTo(maxZoom ** value)}
            onPointerUp={() => document.activeElement?.blur()}
          />
          <Tooltip title="Zoom in (Ctrl + scroll)">
            <span>
              <IconButton size="small" aria-label="Zoom in" disabled={currentZoom >= maxZoom} onClick={() => zoomTo(currentZoom * ZOOM_STEP)}>
                <ZoomInIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="timeline-scroll"
        onScroll={(e) => {
          const { scrollLeft } = e.currentTarget;
          setView((current) => ({ ...current, left: scrollLeft }));
        }}
        onWheel={(e) => {
          if (e.ctrlKey) {
            zoomTo(currentZoom * (e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP), e.clientX);
          }
        }}
      >
        <div
          ref={contentRef}
          className="timeline-content"
          style={{ width: width || "100%" }}
          onPointerDown={(e) => startDrag(e, "playhead")}
          onPointerMove={handleDrag}
          onPointerUp={endDrag}
          onLostPointerCapture={endDrag}
        >
          <div className="timeline-ruler">
            {ticks.map(({ time, major }) => (
              <div key={time} className={`timeline-tick ${major ? "timeline-tick--major" : ""}`} style={{ left: time * scale }}>
                {major && <span>{formatTimecode(time, rulerStep.step < 1)}</span>}
              </div>
            ))}
          </div>

          <div className="timeline-track">
            <div className="timeline-range" style={{ left: inPoint * scale, width: Math.max(0, outPoint - inPoint) * scale }}>
              <div className="timeline-handle timeline-handle-in" title="Start (I)" onPointerDown={(e) => startDrag(e, "in")} />
              <div className="timeline-handle timeline-handle-out" title="End (O)" onPointerDown={(e) => startDrag(e, "out")} />
            </div>
          </div>

          <div className="timeline-labels">
            <span style={{ width: LABEL_WIDTH, left: labels.start }}>{formatTimecode(inPoint)}</span>
            <span style={{ width: LABEL_WIDTH, left: labels.end }}>{formatTimecode(outPoint)}</span>
          </div>

          <Playhead currentTime={currentTime} getTime={getTime} scale={scale} width={width} scrollRef={scrollRef} dragRef={dragRef} />
        </div>
      </div>
    </div>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton, Slider, Tooltip } from "@mui/material";
import VolumeOffIcon from "@mui/icons-material/VolumeOff";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import { getSectionEnd, getTrimRange, locateTime, placeSection, snapSection } from "../lib/sections.js";
import { clamp, formatTimecode, getRulerStep, getRulerTicks, placeCutLabels, placeGrabArea, placeTrimLabels, snapTime } from "../lib/timeline.js";
import { getTextEnd, getTextRange, getTextRows } from "../lib/texts.js";
import "./editortimeline.css";

const MINIMUM_CLIP_LENGTH = 3;
const MAX_PIXELS_PER_SECOND = 200;
const ZOOM_STEP = 1.5;
const SNAP_PIXELS = 8;
const DRAG_START_PIXELS = 4;
const LABEL_WIDTH = 64;
const SCRUB_END_GAP = 0.01;
const TRIM_ROOM = 0.1;

function Playhead({ currentTime, getTime, scale, width, scrollRef, dragRef }) {
  const [time, setTime] = useState(currentTime);
  const lastTimeRef = useRef(time);

  useLayoutEffect(() => {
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

export default function EditorTimeline({ duration, currentTime, sections, edit, texts = [], sounds = {}, selected = null, selectedText = null, onSeek, onTrim, onMove, onSelect, onSelectText, onTextChange, onDropFiles, getTime, getFrameTime, getFrameLength, children }) {
  const scrollRef = useRef(null);
  const contentRef = useRef(null);
  const dragRef = useRef(null);
  const anchorRef = useRef(null);
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState({ left: 0, width: 0 });
  const [drag, setDrag] = useState(null);

  const start = sections[0].at;
  const end = getSectionEnd(sections[sections.length - 1]);
  const last = sections[sections.length - 1];
  const trimmed = (last.duration - last.end) / (last.speed ?? 1);
  const total = sections.length > 1
    ? Math.max(sections.some((section) => section.clip) ? 0 : duration, end + Math.min(trimmed, end * TRIM_ROOM))
    : end + trimmed;
  const movable = Boolean(onMove) && sections.length > 1;
  const playheadPlace = locateTime(sections, currentTime);
  const highlighted = selected ?? (playheadPlace.gap ? null : sections[playheadPlace.position].index);
  const draggedStart = drag?.type === "start" ? sections.find((section) => section.index === drag.index)?.at : undefined;

  const fitScale = duration ? view.width / total : 0;
  const maxZoom = fitScale ? Math.max(1, MAX_PIXELS_PER_SECOND / fitScale) : 1;
  const currentZoom = Math.min(zoom, maxZoom);
  const scale = drag ? drag.scale : fitScale * currentZoom;
  const width = total * scale;
  const rulerStep = getRulerStep(scale);
  const ticks = scale ? getRulerTicks(rulerStep, view.left / scale, Math.min(total, (view.left + view.width) / scale)) : [];
  const labels = placeTrimLabels(start * scale, end * scale, LABEL_WIDTH, width);
  const cuts = sections.flatMap((section) => [section.at, getSectionEnd(section)]).slice(1, -1);
  const cutLabels = placeCutLabels(cuts.map((time) => time * scale), labels, LABEL_WIDTH);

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
    if (anchorRef.current && !drag) {
      scrollRef.current.scrollLeft = anchorRef.current.time * scale - anchorRef.current.x;
      anchorRef.current = null;
    }
  }, [scale, drag]);

  useEffect(() => {
    if (draggedStart !== undefined) {
      onSeek(draggedStart);
    }
  }, [draggedStart]);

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
    return (x - contentRef.current.getBoundingClientRect().left) / scale;
  }

  function getBar(at, length) {
    const bar = { left: at * scale, width: length * scale };
    const grab = placeGrabArea(bar.left, bar.width, width);
    return { isShort: Boolean(grab), style: grab ? { ...bar, "--grab-left": `${grab.left}px`, "--grab-width": `${grab.width}px` } : bar };
  }

  function scrub(time) {
    onSeek(clamp(time, start, Math.max(start, end - SCRUB_END_GAP)));
  }

  function startDrag(e, type, position) {
    if (e.button !== 0) {
      return;
    }

    e.stopPropagation();
    contentRef.current.setPointerCapture(e.pointerId);
    const time = getPointerTime(e);
    if (type === "playhead") {
      dragRef.current = { type };
      onSelect?.(null);
      scrub(time);
      return;
    }

    const section = sections[position];
    const { index } = section;
    const playhead = getTime?.() ?? currentTime;
    onSelect?.(index);
    if (type === "move") {
      const others = sections.filter((other) => other !== section);
      const snapTargets = [playhead, ...others.flatMap((other) => [other.at, getSectionEnd(other)])];
      dragRef.current = { type, index, time, x: e.clientX, point: section.at, length: getSectionEnd(section) - section.at, others, snapTargets, edit };
      return;
    }

    const point = type === "start" ? section.at : getSectionEnd(section);
    dragRef.current = {
      type,
      index,
      time,
      point,
      edit,
      range: getTrimRange(sections, position, type, sections.length > 1 ? undefined : MINIMUM_CLIP_LENGTH),
      snapTargets: Math.abs(playhead - point) * scale > SNAP_PIXELS ? [playhead] : [],
    };
    setDrag({ type, index, scale });
  }

  function startTextDrag(e, edge, index) {
    if (e.button !== 0) {
      return;
    }

    e.stopPropagation();
    contentRef.current.setPointerCapture(e.pointerId);
    onSelectText(index);
    const item = texts[index];
    const others = texts.filter((other) => other !== item && other.kind === item.kind).sort((a, b) => a.at - b.at);
    dragRef.current = {
      type: "text",
      edge,
      index,
      item,
      x: e.clientX,
      time: getPointerTime(e),
      others: item.kind === "subtitle" ? others.map(({ at, length }) => ({ at, start: 0, end: length })) : [],
      range: getTextRange(texts, index, edge, total, getFrameLength(item.at)),
      snapTargets: [
        getFrameTime() ?? currentTime,
        ...sections.flatMap((section) => [section.at, getSectionEnd(section)]),
        ...others.flatMap((other) => [other.at, getTextEnd(other)]),
      ],
    };
  }

  function dragText({ edge, index, item, others, range, snapTargets, time: startTime }, time) {
    const distance = SNAP_PIXELS / scale;
    const point = (edge === "end" ? getTextEnd(item) : item.at) + time - startTime;
    if (edge === "move") {
      const at = clamp(snapSection(point, item.length, snapTargets, distance), 0, Math.max(0, total - item.length));
      onTextChange(index, { at: placeSection(others, item.length, at) });
      return;
    }

    const snapped = clamp(snapTime(point, snapTargets, distance), ...range);
    if (edge === "end") {
      onTextChange(index, { length: snapped - item.at });
    } else {
      const start = { at: snapped, length: getTextEnd(item) - snapped };
      onTextChange(index, item.kind === "sound" ? { ...start, from: Math.max(0, item.from + snapped - item.at) } : start);
    }
  }

  function handleDrag(e) {
    const current = dragRef.current;
    const waiting = current?.type === "text" ? !current.moving : current?.type === "move" && !drag;
    if (!current || (waiting && Math.abs(e.clientX - current.x) < DRAG_START_PIXELS)) {
      return;
    }

    const visible = scrollRef.current.getBoundingClientRect();
    scrollRef.current.scrollLeft += (e.clientX - clamp(e.clientX, visible.left, visible.right)) / 4;

    const time = getPointerTime(e);
    if (current.type === "playhead") {
      scrub(time);
      return;
    }

    if (current.type === "text") {
      current.moving = true;
      dragText(current, time);
      return;
    }

    const point = current.point + time - current.time;
    if (current.type === "move") {
      setDrag((active) => active ?? { type: "move", index: current.index, scale });
      onMove(current.index, placeSection(current.others, current.length, snapSection(point, current.length, current.snapTargets, SNAP_PIXELS / scale)), current.edit);
      return;
    }

    onTrim(current.index, current.type, clamp(snapTime(point, current.snapTargets, SNAP_PIXELS / scale), ...current.range), current.edit);
  }

  function endDrag() {
    const current = dragRef.current;
    dragRef.current = null;
    if (current && drag) {
      const section = sections.find(({ index }) => index === drag.index);
      const time = drag.type === "end" ? getSectionEnd(section) : section.at;
      anchorRef.current = { time, x: time * scale - scrollRef.current.scrollLeft };
      setDrag(null);
    }
  }

  function renderRow(row) {
    return (
      <div key={`${row[0].item.kind}-${row[0].index}`} className="timeline-row">
        {row.map(({ index, item }) => {
          const { isShort, style } = getBar(item.at, item.length);
          return (
            <div
              key={index}
              className={[
                `timeline-text timeline-text--${item.music ? "music" : item.kind}`,
                isShort && "timeline-short",
                index === selectedText && "timeline-text--selected",
              ].filter(Boolean).join(" ")}
              style={style}
              title={item.text ?? item.name}
              onPointerDown={(e) => startTextDrag(e, "move", index)}
            >
              {sounds[item.src]?.wave && (
                <svg className="timeline-wave" viewBox={`${item.from} -1 ${item.length} 2`} preserveAspectRatio="none" aria-hidden="true">
                  <path d={sounds[item.src].wave} />
                </svg>
              )}
              <span>{item.text ?? item.name}</span>
              <div className="timeline-handle timeline-handle-in" onPointerDown={(e) => startTextDrag(e, "start", index)} />
              <div className="timeline-handle timeline-handle-out" onPointerDown={(e) => startTextDrag(e, "end", index)} />
            </div>
          );
        })}
      </div>
    );
  }

  if (!duration) return null;

  return (
    <div className="timeline">
      <div className="timeline-toolbar">
        <span className="timeline-length">Length {formatTimecode(end - start)}</span>
        {children && <div className="timeline-tools">{children}</div>}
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
          onDrop={onDropFiles && ((e) => {
            e.preventDefault();
            e.stopPropagation();
            onDropFiles([...e.dataTransfer.files], getPointerTime(e));
          })}
        >
          <div className="timeline-ruler">
            {ticks.map(({ time, major }) => (
              <div key={time} className={`timeline-tick ${major ? "timeline-tick--major" : ""}`} style={{ left: time * scale }}>
                {major && <span>{formatTimecode(time, rulerStep.step < 1)}</span>}
              </div>
            ))}
          </div>

          {getTextRows(texts).map(renderRow)}

          <div className="timeline-track">
            <div className="timeline-black" style={{ left: start * scale, width: (end - start) * scale }} />
            {sections.map((section, position) => {
              const { isShort, style } = getBar(section.at, Math.max(0, getSectionEnd(section) - section.at));
              return (
                <div
                  key={section.index}
                  className={[
                    "timeline-range",
                    isShort && "timeline-short",
                    sections.length > 1 && section.index === highlighted && "timeline-range--current",
                    movable && "timeline-range--movable",
                  ].filter(Boolean).join(" ")}
                  style={style}
                  onPointerDown={movable ? (e) => startDrag(e, "move", position) : undefined}
                >
                  <div className="timeline-range-marks">
                    {section.speed !== undefined && section.speed !== 1 && <span>{section.speed}×</span>}
                    {section.muted && <VolumeOffIcon titleAccess="Muted" />}
                    {section.label && <span>{section.label}</span>}
                  </div>
                  <div className="timeline-handle timeline-handle-in" title="Start (I)" onPointerDown={(e) => startDrag(e, "start", position)} />
                  <div className="timeline-handle timeline-handle-out" title="End (O)" onPointerDown={(e) => startDrag(e, "end", position)} />
                </div>
              );
            })}
          </div>

          {getTextRows(texts, ["sound"]).map(renderRow)}

          <div className="timeline-labels">
            <span style={{ width: LABEL_WIDTH, left: labels.start }}>{formatTimecode(start)}</span>
            {cutLabels.map(({ index, left }) => (
              <span key={index} className="timeline-cut-label" style={{ width: LABEL_WIDTH, left }}>{formatTimecode(cuts[index])}</span>
            ))}
            <span style={{ width: LABEL_WIDTH, left: labels.end }}>{formatTimecode(end)}</span>
          </div>

          <Playhead currentTime={currentTime} getTime={getTime} scale={scale} width={width} scrollRef={scrollRef} dragRef={dragRef} />
        </div>
      </div>
    </div>
  );
}

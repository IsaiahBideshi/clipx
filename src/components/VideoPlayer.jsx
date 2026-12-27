import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import PauseIcon from "@mui/icons-material/Pause";
import SkipPreviousIcon from "@mui/icons-material/SkipPrevious";
import SkipNextIcon from "@mui/icons-material/SkipNext";
import VolumeOffIcon from "@mui/icons-material/VolumeOff";
import VolumeUpIcon from "@mui/icons-material/VolumeUp";
import VolumeDownIcon from "@mui/icons-material/VolumeDown";
import FullscreenIcon from "@mui/icons-material/Fullscreen";
import FullscreenExitIcon from "@mui/icons-material/FullscreenExit";
import HdIcon from "@mui/icons-material/Hd";
import SdIcon from "@mui/icons-material/Sd";
import { isTextEntryActive } from "../lib/hotkeys.js";
import { formatTime, spreadPins } from "../lib/clipSocial.js";
import { hasWatched } from "../lib/clipViews.js";
import { getSectionEnd, locateTime } from "../lib/sections.js";
import { clamp } from "../lib/timeline.js";
import "./player.css";

const IDLE_HIDE_MS = 1200;
const GAP_UPDATE_MS = 250;
const SEEK_TOLERANCE = 0.001;
const WHOLE_VIDEO = [{ start: 0, end: Infinity, at: 0 }];

function getParts(sections, src, durations) {
  const lastDuration = Object.values(durations).at(-1) ?? 0;
  return sections.map((section) => {
    const part = { src, speed: 1, muted: false, ...section };
    return { ...part, end: Number.isFinite(part.end) ? part.end : Math.max(part.start, durations[part.src] ?? lastDuration) };
  });
}

function isTouching(part, next) {
  return Math.abs(next.at - getSectionEnd(part)) < SEEK_TOLERANCE && Math.abs(next.start - part.end) < SEEK_TOLERANCE;
}

export default function VideoPlayer({
  ref,
  src,
  originalSrc,
  poster,
  crossOrigin,
  volume = 1,
  muted = false,
  sections = WHOLE_VIDEO,
  startAt = 0,
  showSkipButtons = false,
  className,
  header,
  pins = [],
  onNextClip,
  onPrevClip,
  onLoadedMetadata,
  onTimeUpdate,
  onPartChange,
  onPlay,
  onPause,
  onEnded,
  onWatched,
  onVolumeChange,
  onKeyDown,
  autoPlay = true,
  children
}) {
  const videosRef = useRef(new Map());
  const durationsRef = useRef({});
  const srcRef = useRef(src);
  const shellRef = useRef(null);
  const idleTimerRef = useRef(null);
  const callbacksRef = useRef({});
  const autoplayedRef = useRef(false);
  const stateRef = useRef({});
  const resumeRef = useRef(null);
  const watchedRef = useRef(false);
  const placeRef = useRef({ el: null, position: 0, gapTime: null, playing: false });

  const [useOriginal, setUseOriginal] = useState(false);
  const [durations, setDurations] = useState({});
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMouseIdle, setIsMouseIdle] = useState(false);
  const [loading, setLoading] = useState(true);
  const [hasDimensions, setHasDimensions] = useState(false);
  const [shown, setShown] = useState({ position: 0, gap: false });

  const activeSrc = useOriginal && originalSrc ? originalSrc : src;
  const parts = getParts(sections, activeSrc, durations);
  const sources = [...new Set(parts.map((part) => part.src))];
  const shownPart = parts[shown.position] ?? parts[0];
  const duration = durations[parts[0].src] ?? 0;
  const start = parts[0].at;
  const end = getSectionEnd(parts[parts.length - 1]);
  const hasCuts = parts.length > 1;
  const sectionsKey = JSON.stringify([activeSrc, sections]);

  const durationSafe = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const volumePercent = Math.round((muted ? 0 : volume) * 100);
  const length = Math.max(0, end - start);
  const position = clamp(currentTime - start, 0, length);
  const miniProgressPct = length ? (position / length) * 100 : 0;
  const shouldUseIdleUi = isFullscreen && isMouseIdle;
  const pinPositions = durationSafe ? spreadPins(pins.map((pin) => Math.min(pin.at / durationSafe, 1))) : [];

  useEffect(() => {
    callbacksRef.current = { onLoadedMetadata, onTimeUpdate, onPartChange, onPlay, onPause, onEnded, onWatched, onVolumeChange, onKeyDown, onNextClip, onPrevClip };
  });

  useLayoutEffect(() => {
    const time = getTime();
    const playing = isRunning();
    const isNewVideo = srcRef.current !== src;
    srcRef.current = src;
    stateRef.current.parts = parts;
    const { el } = placeRef.current;
    if (el && !isNewVideo) {
      seek(time >= start && time < end ? time : start, playing);
    } else {
      placeRef.current = { el: null, position: 0, gapTime: null, playing: false };
      resumeRef.current = null;
      autoplayedRef.current = false;
      setShown({ position: 0, gap: false });
      setLoading(true);
      setHasDimensions(false);
    }

    if (el && !el.isConnected) {
      el.removeAttribute("src");
      el.load();
    }
  }, [sectionsKey, src]);

  useEffect(() => {
    stateRef.current = { parts, volume, muted };
  });

  useEffect(() => {
    if (!hasCuts) return undefined;

    let frame = 0;
    let checkedAt = performance.now();
    let updatedAt = checkedAt;

    function check(now) {
      const place = placeRef.current;
      const { el } = place;
      const { parts } = stateRef.current;
      const part = parts[place.position];
      if (place.gapTime !== null) {
        if (place.playing) {
          place.gapTime += Math.max(0, now - checkedAt) / 1000;
          if (place.gapTime >= part.at) {
            seek(part.at, true);
          } else if (now - updatedAt > GAP_UPDATE_MS) {
            updatedAt = now;
            updateTime(place.gapTime);
          }
        }
      } else if (el?.readyState >= 2 && !el.seeking && el.currentTime >= part.end && (!el.paused || el.ended)) {
        const next = parts[place.position + 1];
        if (!next) {
          finish();
        } else if (next.src === part.src && isTouching(part, next) && !el.ended) {
          place.position += 1;
          showPart(el, next);
        } else {
          seek(getSectionEnd(part), true);
        }
      }
      checkedAt = now;
      frame = requestAnimationFrame(check);
    }

    frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [hasCuts]);

  function getTime() {
    const { el, position, gapTime } = placeRef.current;
    const part = stateRef.current.parts?.[position];
    if (!part) return 0;
    return gapTime ?? resumeRef.current?.time ?? part.at + clamp((el?.currentTime ?? 0) - part.start, 0, part.end - part.start) / part.speed;
  }

  function updateTime(time) {
    setCurrentTime(time);
    callbacksRef.current.onTimeUpdate?.(time);
  }

  function isRunning() {
    const { el, playing } = placeRef.current;
    return playing || (resumeRef.current ? resumeRef.current.playing : Boolean(el && !el.paused && !el.ended));
  }

  function applySound() {
    const { el, position } = placeRef.current;
    if (!el) return;
    const { parts, volume, muted } = stateRef.current;
    el.volume = volume;
    el.muted = muted || parts[position].muted;
  }

  function showPart(el, part) {
    const { position, gapTime } = placeRef.current;
    setShown({ position, gap: gapTime !== null });
    applySound();
    el.playbackRate = part.speed;
    callbacksRef.current.onPartChange?.(el, part);
  }

  function prepareNextPart() {
    const { parts } = stateRef.current;
    const { position } = placeRef.current;
    const next = parts[position + 1];
    const el = next && next.src !== parts[position].src ? videosRef.current.get(next.src) : null;
    if (el?.readyState > 0 && Math.abs(el.currentTime - next.start) > SEEK_TOLERANCE) {
      el.currentTime = next.start;
    }
  }

  function seek(time, playing = isRunning()) {
    const { parts } = stateRef.current;
    const t = clamp(time, parts[0].at, getSectionEnd(parts[parts.length - 1]));
    const { position, gap, source } = locateTime(parts, t);
    const part = parts[position];
    const el = videosRef.current.get(part.src);
    const { el: previous } = placeRef.current;
    const loaded = el?.readyState > 0;
    if (!loaded && !previous) {
      resumeRef.current = playing ? { time: null, playing } : null;
      return;
    }

    resumeRef.current = loaded || gap ? null : { time: t, playing };
    placeRef.current = { el, position, gapTime: gap ? t : null, playing: gap && playing };
    if (previous !== el) {
      previous?.pause();
      setLoading(!(el?.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA));
    }
    if (gap) {
      el?.pause();
      setIsPlaying(playing);
    }
    if (loaded) {
      if (Math.abs(el.currentTime - source) > SEEK_TOLERANCE) {
        el.currentTime = source;
      }
      if (!gap && playing && el.paused) {
        el.play().catch(() => {});
      }
      showPart(el, part);
    } else {
      setShown({ position, gap });
    }
    updateTime(t);
  }

  function play() {
    if (placeRef.current.gapTime !== null) {
      placeRef.current.playing = true;
      setIsPlaying(true);
      return;
    }

    const { parts } = stateRef.current;
    const time = getTime();
    seek(time >= getSectionEnd(parts[parts.length - 1]) ? parts[0].at : time, true);
  }

  function pause() {
    if (placeRef.current.playing || resumeRef.current?.playing) {
      placeRef.current.playing = false;
      resumeRef.current = resumeRef.current && { ...resumeRef.current, playing: false };
      setIsPlaying(false);
    }
    placeRef.current.el?.pause();
  }

  function finish() {
    pause();
    seek(stateRef.current.parts[0].at, false);
  }

  function togglePlay() {
    if (isRunning()) {
      pause();
    } else {
      play();
    }
  }

  function toggleMute() {
    const { volume, muted } = stateRef.current;
    callbacksRef.current.onVolumeChange?.({
      volume: Number.isFinite(volume) ? volume : 1,
      muted: !muted,
    });
  }

  function handleVolumeChange(value) {
    const v = Math.max(0, Math.min(1, value));
    callbacksRef.current.onVolumeChange?.({ volume: v, muted: v === 0 });
  }

  async function toggleFullscreen() {
    const shell = shellRef.current;
    if (!shell) return;

    if (document.fullscreenElement === shell) {
      await document.exitFullscreen();
      return;
    }

    await shell.requestFullscreen();
  }

  function scheduleIdle() {
    if (!isFullscreen) return;

    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
    }

    idleTimerRef.current = setTimeout(() => {
      setIsMouseIdle(true);
    }, IDLE_HIDE_MS);
  }

  function handlePointerActivity() {
    if (!isFullscreen) {
      if (isMouseIdle) setIsMouseIdle(false);
      return;
    }

    if (isMouseIdle) {
      setIsMouseIdle(false);
    }
    scheduleIdle();
  }

  useImperativeHandle(ref, () => ({
    play,
    pause,
    togglePlay,
    seek,
    get duration() {
      return duration;
    },
    get currentTime() {
      return placeRef.current.el ? getTime() : currentTime;
    },
    get paused() {
      return !isRunning();
    },
    get element() {
      return placeRef.current.el;
    },
  }), [duration, currentTime]);

  useEffect(() => {
    function onKeyDown(e) {
      const { parts, volume } = stateRef.current;
      const { at: start } = parts[0];
      const end = getSectionEnd(parts[parts.length - 1]);

      if (isTextEntryActive(e)) return;

      if (e.ctrlKey && e.key === "ArrowLeft") {
        e.preventDefault();
        callbacksRef.current.onPrevClip?.();
        return;
      }
      if (e.ctrlKey && e.key === "ArrowRight") {
        e.preventDefault();
        callbacksRef.current.onNextClip?.();
        return;
      }
      if (e.ctrlKey) return;

      if (e.key >= "0" && e.key <= "9") {
        e.preventDefault();
        seek(start + (e.key / 10) * (end - start));
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        handleVolumeChange(volume + 0.1);
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        handleVolumeChange(volume - 0.1);
      }

      const seekStep = e.shiftKey ? 1 : 5;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        seek(getTime() - seekStep);
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        seek(getTime() + seekStep);
      }

      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      }

      if (e.code === "KeyF") {
        e.preventDefault();
        toggleFullscreen();
      }
      if (e.code === "KeyM") {
        e.preventDefault();
        toggleMute();
      }

      callbacksRef.current.onKeyDown?.(e);
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    function onFullscreenChange() {
      setIsFullscreen(document.fullscreenElement === shellRef.current);
    }

    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!isFullscreen) {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
      }
      setIsMouseIdle(false);
    }
  }, [isFullscreen]);

  useEffect(() => {
    return () => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
      }
    };
  }, []);

  useEffect(applySound, [volume, muted]);

  useEffect(prepareNextPart, [shown.position, sectionsKey]);

  function isFront(el) {
    const { parts } = stateRef.current;
    return el === (placeRef.current.el ?? videosRef.current.get(parts[0].src));
  }

  function handleLoadedMetadata(el, source) {
    const started = Boolean(placeRef.current.el);
    const time = started ? getTime() : startAt || parts[0].at;
    const playing = isRunning();
    durationsRef.current = { ...durationsRef.current, [source]: el.duration };
    stateRef.current.parts = getParts(sections, activeSrc, durationsRef.current);
    setDurations(durationsRef.current);
    if (started || !isFront(el)) {
      el.pause();
    }
    if (!isFront(el)) {
      prepareNextPart();
      return;
    }

    if (started) {
      autoplayedRef.current = true;
    }
    placeRef.current.el = el;
    seek(time, playing);
    setHasDimensions(true);
    callbacksRef.current.onLoadedMetadata?.(el.duration);
  }

  return (
    <div
      className={`video-player-shell ${className || ""} ${hasDimensions ? "" : "video-player-shell-loading"}`.trim()}
      ref={shellRef}
      onMouseMove={handlePointerActivity}
      onMouseEnter={handlePointerActivity}
      onMouseDown={handlePointerActivity}
      onMouseLeave={scheduleIdle}
    >
      {loading && !shown.gap && (
        <div className="video-loader">
          <div className="spinner"></div>
        </div>
      )}
      {sources.map((source, index) => (
        <video
          key={source ?? index}
          ref={(el) => {
            videosRef.current.set(source, el);
            return () => videosRef.current.delete(source);
          }}
          src={source}
          crossOrigin={crossOrigin}
          onLoadedMetadata={(e) => handleLoadedMetadata(e.currentTarget, source)}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            const { position, gapTime } = placeRef.current;
            if (!isFront(el)) return;
            if (!watchedRef.current && hasWatched(el.played, el.duration)) {
              watchedRef.current = true;
              callbacksRef.current.onWatched?.();
            }
            if (gapTime !== null) return;
            if (position === parts.length - 1 && end > start && el.currentTime >= parts[position].end && !el.paused) {
              finish();
              return;
            }
            updateTime(getTime());
          }}
          onClick={togglePlay}
          onPlay={(e) => {
            if (!isFront(e.currentTarget)) return;
            setIsPlaying(true);
            autoplayedRef.current = true;
            callbacksRef.current.onPlay?.();
          }}
          onPause={(e) => {
            if (!isFront(e.currentTarget) || placeRef.current.playing) return;
            setIsPlaying(false);
            callbacksRef.current.onPause?.();
          }}
          onEnded={(e) => {
            if (!isFront(e.currentTarget)) return;
            setIsPlaying(false);
            callbacksRef.current.onEnded?.();
          }}
          onWaiting={(e) => isFront(e.currentTarget) && setLoading(true)}
          onCanPlay={(e) => {
            if (!isFront(e.currentTarget)) return;
            setLoading(false);
            if (autoPlay && !autoplayedRef.current) {
              autoplayedRef.current = true;
              play();
            }
          }}
          onVolumeChange={(e) => {
            const el = e.currentTarget;
            const { parts, volume, muted } = stateRef.current;
            if (isFront(el) && (el.volume !== volume || el.muted !== (muted || parts[placeRef.current.position].muted))) {
              callbacksRef.current.onVolumeChange?.({ volume: el.volume, muted: el.muted });
            }
          }}
          onError={(e) => {
            console.error("VideoPlayer: Video playback error", e);
            setLoading(false);
          }}
          autoPlay={autoPlay}
          preload="auto"
          className={[
            "video-player-element",
            source !== shownPart.src && "video-player-element-back",
            source === shownPart.src && shown.gap && "video-player-element-gap",
          ].filter(Boolean).join(" ")}
          style={shownPart.crop === undefined ? undefined : { objectPosition: `${shownPart.crop * 100}% 50%` }}
          onDoubleClick={toggleFullscreen}
          poster={index === 0 ? poster : undefined}
        />
      ))}

      {children}

      {header && (
        <div className={`video-player-header ${shouldUseIdleUi ? "controls-hidden" : ""}`}>{header}</div>
      )}

      <div className={`video-player-controls ${shouldUseIdleUi ? "controls-hidden" : ""}`} onClick={(e) => e.stopPropagation()}>
        <div className="video-progress-row">
          <span>{formatTime(position)}</span>
          <div className="video-seek">
            {pinPositions.length > 0 && (
              <div className="video-pins">
                {pins.map((pin, index) => (
                  <button
                    key={pin.id}
                    type="button"
                    className={`video-pin${pin.active ? " active" : ""}`}
                    style={{ left: `${pinPositions[index] * 100}%` }}
                    aria-label={`${pin.name} at ${formatTime(pin.at)}: ${pin.text}`}
                    onClick={pin.onClick}
                  >
                    {pin.avatar}
                    <span
                      className="video-pin-tip"
                      style={{ transform: `translateX(-${pinPositions[index] * 100}%)` }}
                      aria-hidden="true"
                    >
                      {pin.text}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <input
              type="range"
              min={0}
              max={length}
              step={0.01}
              value={position}
              onChange={(e) => seek(start + Number(e.target.value))}
              onPointerUp={(e) => e.currentTarget.blur()}
              aria-label="Seek"
              className="video-seek-slider"
            />
          </div>
          <span>{formatTime(length)}</span>
        </div>

        <div className="video-actions-row">
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            {showSkipButtons && (
              <button className="play-button" title="Previous (ctrl + ←)" type="button" onClick={onPrevClip} aria-label="Prev">
                <SkipPreviousIcon />
              </button>
            )}
            <button className="play-button" title={isPlaying ? "Pause (Spacebar)" : "Play (Spacebar)"} type="button" onClick={togglePlay} aria-label={isPlaying ? "Pause" : "Play"}>
              {isPlaying ? <PauseIcon /> : <PlayArrowIcon />}
            </button>
            {showSkipButtons && (
              <button className="play-button" title="Next (ctrl + →)" type="button" onClick={onNextClip} aria-label="Next">
                <SkipNextIcon />
              </button>
            )}
          </div>

          <div className="video-volume-group">
            <button className="mute-button" title={muted ? "Unmute" : "Mute"} type="button" onClick={toggleMute} aria-label={muted ? "Unmute" : "Mute"}>
              {muted || volume === 0 ? (<VolumeOffIcon />) :
                volume < 0.5 ? (<VolumeDownIcon />) : (<VolumeUpIcon />)
              }
            </button>

            <input
              type="range"
              min={0}
              max={100}
              value={volumePercent}
              onChange={(e) => handleVolumeChange(Number(e.target.value) / 100)}
              onPointerUp={(e) => e.currentTarget.blur()}
              aria-label="Volume"
              className="video-volume-slider"
            />

            {originalSrc && (
              <button className="play-button" title={useOriginal ? "Original quality: on" : "Original quality: off"} type="button" onClick={() => setUseOriginal((value) => !value)} aria-label="Original quality" aria-pressed={useOriginal}>
                {useOriginal ? <HdIcon /> : <SdIcon />}
              </button>
            )}

            <button className="play-button" title="Fullscreen (F)" type="button" onClick={toggleFullscreen} aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}>
              {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
            </button>
          </div>
        </div>
      </div>

      {shouldUseIdleUi && (
        <div className="video-mini-timeline-wrap" onClick={(e) => e.stopPropagation()}>
          <input
            type="range"
            min={0}
            max={length}
            step={0.01}
            value={position}
            onChange={(e) => seek(start + Number(e.target.value))}
            onPointerUp={(e) => e.currentTarget.blur()}
            aria-label="Seek timeline"
            className="video-mini-seek-slider"
            style={{ "--mini-progress": `${Math.max(0, Math.min(100, miniProgressPct))}%` }}
          />
        </div>
      )}
    </div>
  );
}
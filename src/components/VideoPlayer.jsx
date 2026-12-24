import { useEffect, useImperativeHandle, useRef, useState } from "react";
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

function getParts(sections, duration) {
  return sections.map(({ start, end, at }) => ({ start, end: Number.isFinite(end) ? end : Math.max(start, duration), at }));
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
  showSkipButtons = false,
  className,
  header,
  pins = [],
  onNextClip,
  onPrevClip,
  onLoadedMetadata,
  onTimeUpdate,
  onPlay,
  onPause,
  onEnded,
  onWatched,
  onVolumeChange,
  onKeyDown,
  autoPlay = true
}) {
  const videoRef = useRef(null);
  const shellRef = useRef(null);
  const idleTimerRef = useRef(null);
  const callbacksRef = useRef({});
  const autoplayedRef = useRef(false);
  const stateRef = useRef({});
  const resumeRef = useRef(null);
  const watchedRef = useRef(false);
  const placeRef = useRef({ position: 0, gapTime: null, playing: false });

  const [useOriginal, setUseOriginal] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMouseIdle, setIsMouseIdle] = useState(false);
  const [loading, setLoading] = useState(true);
  const [hasDimensions, setHasDimensions] = useState(false);
  const [inGap, setInGap] = useState(false);

  const activeSrc = useOriginal && originalSrc ? originalSrc : src;
  const parts = getParts(sections, duration);
  const start = parts[0].at;
  const end = getSectionEnd(parts[parts.length - 1]);
  const hasCuts = parts.length > 1;
  const sectionsKey = JSON.stringify(sections);

  const durationSafe = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const volumePercent = Math.round((muted ? 0 : volume) * 100);
  const length = Math.max(0, end - start);
  const position = clamp(currentTime - start, 0, length);
  const miniProgressPct = length ? (position / length) * 100 : 0;
  const shouldUseIdleUi = isFullscreen && isMouseIdle;
  const pinPositions = durationSafe ? spreadPins(pins.map((pin) => Math.min(pin.at / durationSafe, 1))) : [];

  useEffect(() => {
    callbacksRef.current = { onLoadedMetadata, onTimeUpdate, onPlay, onPause, onEnded, onWatched, onVolumeChange, onKeyDown, onNextClip, onPrevClip };
  });

  useEffect(() => {
    const time = getTime();
    stateRef.current.parts = parts;
    if (videoRef.current?.readyState > 0) {
      seek(time >= start && time < end ? time : start);
    } else {
      placeRef.current = { position: 0, gapTime: null, playing: false };
      setInGap(false);
    }
  }, [sectionsKey]);

  useEffect(() => {
    stateRef.current = { parts, volume, muted };
  });

  useEffect(() => {
    setLoading(true);
    setHasDimensions(false);
    autoplayedRef.current = false;
  }, [activeSrc]);

  useEffect(() => {
    if (!hasCuts) return undefined;

    let frame = 0;
    let checkedAt = performance.now();
    let updatedAt = checkedAt;

    function check(now) {
      const el = videoRef.current;
      const place = placeRef.current;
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
        } else if (Math.abs(next.at - getSectionEnd(part)) < SEEK_TOLERANCE && Math.abs(next.start - part.end) < SEEK_TOLERANCE && !el.ended) {
          place.position += 1;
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
    const { position, gapTime } = placeRef.current;
    const part = stateRef.current.parts?.[position];
    if (!part) return 0;
    return gapTime ?? part.at + clamp((videoRef.current?.currentTime ?? 0) - part.start, 0, part.end - part.start);
  }

  function updateTime(time) {
    setCurrentTime(time);
    callbacksRef.current.onTimeUpdate?.(time);
  }

  function isRunning() {
    const el = videoRef.current;
    return placeRef.current.playing || Boolean(el && !el.paused && !el.ended);
  }

  function seek(time, playing = isRunning()) {
    const el = videoRef.current;
    if (!el) return;
    const { parts } = stateRef.current;
    const t = clamp(time, parts[0].at, getSectionEnd(parts[parts.length - 1]));
    const { position, gap, source } = locateTime(parts, t);

    placeRef.current = { position, gapTime: gap ? t : null, playing: gap && playing };
    setInGap(gap);
    if (gap) {
      el.pause();
      setIsPlaying(playing);
    }
    if (Math.abs(el.currentTime - source) > SEEK_TOLERANCE) {
      el.currentTime = source;
    }
    if (!gap && playing && el.paused) {
      el.play().catch(() => {});
    }
    updateTime(t);
  }

  function play() {
    const el = videoRef.current;
    if (!el) return;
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
    if (placeRef.current.playing) {
      placeRef.current.playing = false;
      setIsPlaying(false);
    }
    videoRef.current?.pause();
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

  function toggleQuality() {
    const el = videoRef.current;
    resumeRef.current = el ? { time: getTime(), paused: !isRunning() } : null;
    setUseOriginal((value) => !value);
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
      return videoRef.current?.readyState > 0 ? getTime() : currentTime;
    },
    get paused() {
      return !isRunning();
    },
    get element() {
      return videoRef.current;
    },
    resumeAt(time, paused) {
      resumeRef.current = { time, paused };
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

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    const onWaiting = () => setLoading(true);
    const onCanPlay = () => setLoading(false);

    el.addEventListener("waiting", onWaiting);
    el.addEventListener("canplay", onCanPlay);

    el.volume = volume;
    el.muted = muted;

    return () => {
      el.removeEventListener("waiting", onWaiting);
      el.removeEventListener("canplay", onCanPlay);
    };
  }, [volume, muted]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    function handleVolumeChangeEvent() {
      callbacksRef.current.onVolumeChange?.({
        volume: el.volume,
        muted: !!el.muted,
      });
    }

    el.addEventListener("volumechange", handleVolumeChangeEvent);
    return () => el.removeEventListener("volumechange", handleVolumeChangeEvent);
  }, [muted]);

  return (
    <div
      className={`video-player-shell ${className || ""} ${hasDimensions ? "" : "video-player-shell-loading"}`.trim()}
      ref={shellRef}
      onMouseMove={handlePointerActivity}
      onMouseEnter={handlePointerActivity}
      onMouseDown={handlePointerActivity}
      onMouseLeave={scheduleIdle}
    >
      {loading && !inGap && (
        <div className="video-loader">
          <div className="spinner"></div>
        </div>
      )}
      <video
        ref={videoRef}
        src={activeSrc}
        crossOrigin={crossOrigin}
        onLoadedMetadata={(e) => {
          const d = e.target.duration;
          stateRef.current.parts = getParts(sections, d);
          if (resumeRef.current) {
            const { time, paused } = resumeRef.current;
            resumeRef.current = null;
            autoplayedRef.current = true;
            if (paused) {
              e.target.pause();
            }
            seek(time, !paused);
          } else {
            seek(sections[0].at, false);
          }
          setDuration(d);
          setHasDimensions(true);
          callbacksRef.current.onLoadedMetadata?.(d);
        }}
        onTimeUpdate={(e) => {
          const el = e.target;
          if (!watchedRef.current && hasWatched(el.played, el.duration)) {
            watchedRef.current = true;
            callbacksRef.current.onWatched?.();
          }
          const { position, gapTime } = placeRef.current;
          if (gapTime !== null) return;
          if (position === parts.length - 1 && end > start && el.currentTime >= parts[position].end && !el.paused) {
            finish();
            return;
          }
          updateTime(getTime());
        }}
        onClick={togglePlay}
        onPlay={() => {
          setIsPlaying(true);
          autoplayedRef.current = true;
          callbacksRef.current.onPlay?.();
        }}
        onPause={() => {
          if (placeRef.current.playing) return;
          setIsPlaying(false);
          callbacksRef.current.onPause?.();
        }}
        onEnded={() => {
          setIsPlaying(false);
          callbacksRef.current.onEnded?.();
        }}
        onCanPlay={() => {
          setLoading(false);
          const el = videoRef.current;
          if (autoPlay && el && !autoplayedRef.current) {
            autoplayedRef.current = true;
            play();
          }
        }}
        onError={(e) => {
          console.error("VideoPlayer: Video playback error", e);
          setLoading(false);
        }}
        autoPlay={autoPlay}
        preload="auto"
        className={`video-player-element ${inGap ? "video-player-element-gap" : ""}`.trim()}
        onDoubleClick={toggleFullscreen}
        poster={poster}
      />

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
              <button className="play-button" title={useOriginal ? "Original quality: on" : "Original quality: off"} type="button" onClick={toggleQuality} aria-label="Original quality" aria-pressed={useOriginal}>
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
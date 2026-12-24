import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { toClipxUrl, useTrackMix } from "./trackMix.js";
import { getHomeView, getScreenViews } from "./screenLayout.js";
import { buildMix, getMixTracks } from "../../electron/utils/audioMix.js";
import { getManifestFile } from "../../electron/utils/clipManifest.js";
import { clamp, getFrameStep } from "./timeline.js";

const DEFAULT_FRAME_RATE = 60;
const LAST_FRAME_GAP = 0.01;

function useMediaDurations(paths) {
  const [durations, setDurations] = useState({});
  const key = paths.join("|");

  useEffect(() => {
    let cancelled = false;
    const probes = paths.map((filePath) => {
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.onloadedmetadata = () => {
        if (!cancelled) {
          setDurations((current) => ({ ...current, [filePath]: probe.duration }));
        }
      };
      probe.src = toClipxUrl(filePath);
      return probe;
    });

    return () => {
      cancelled = true;
      probes.forEach((probe) => probe.removeAttribute("src"));
    };
  }, [key]);

  return durations;
}

export function useClipPlayback(playerRef, clip, { screenPath, levels, volume, muted }) {
  const isSavedClip = clip.collection === "saved";
  const [group, setGroup] = useState(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoRatio, setVideoRatio] = useState(16 / 9);
  const frameRateRef = useRef(DEFAULT_FRAME_RATE);
  const lastOffsetRef = useRef(null);

  const mixTracks = useMemo(() => getMixTracks(getManifestFile(group?.manifest, clip.name)?.audioTracks), [group, clip.name]);
  const mix = useMemo(() => buildMix(mixTracks, levels), [mixTracks, levels]);

  const views = useMemo(
    () => (group && !isSavedClip && group.files.some((file) => file.path === clip.path) ? getScreenViews(group.files) : []),
    [group, isSavedClip, clip.path]
  );
  const multiScreen = views.length > 1;
  const homePath = useMemo(() => (multiScreen && getHomeView(views, clip.path)?.path) || clip.path, [multiScreen, views, clip.path]);
  const durations = useMediaDurations(multiScreen ? group.files.map((file) => file.path) : []);
  const shifts = useMemo(() => {
    const primaryDuration = durations[clip.path];
    return Object.fromEntries(Object.entries(durations).map(([filePath, fileDuration]) => [filePath, primaryDuration ? primaryDuration - fileDuration : 0]));
  }, [durations, clip.path]);
  const activePath = resolvePath(screenPath);
  const frontView = views.find((view) => view.path === activePath) || null;
  const offset = shifts[activePath] ?? 0;
  const screen = activePath !== clip.path ? { path: activePath, shift: offset } : null;

  useTrackMix(
    playerRef,
    clip.path,
    { mix: isSavedClip ? null : mix, offset, external: activePath !== clip.path },
    volume,
    muted
  );

  function resolvePath(filePath) {
    return multiScreen && views.some((view) => view.path === filePath) ? filePath : homePath;
  }

  function holdPosition(nextScreenPath) {
    const nextPath = resolvePath(nextScreenPath);
    const player = playerRef.current;
    if (nextPath === activePath || !(player?.element?.readyState > 0)) {
      return;
    }

    player.resumeAt(Math.max(0, player.element.currentTime + offset - (shifts[nextPath] ?? 0)), player.paused);
  }

  function loadGroup(cancelledRef) {
    window.clipx?.getClipGroup?.(clip.path)
      .then((clipGroup) => {
        if (!cancelledRef?.cancelled) {
          setGroup(clipGroup);
        }
      })
      .catch((error) => console.error("Failed to load the clip's group:", error));
  }

  useEffect(() => {
    const last = lastOffsetRef.current;
    lastOffsetRef.current = { path: activePath, offset };
    const player = playerRef.current;
    if (last?.path !== activePath || last.offset === offset || !(player?.element?.readyState > 0)) {
      return;
    }

    const time = player.element.currentTime + last.offset - offset;
    if (time >= 0) {
      player.seek(time);
    }
  }, [activePath, offset]);

  useEffect(() => {
    let cancelled = false;
    frameRateRef.current = DEFAULT_FRAME_RATE;
    Promise.resolve(window.clipx?.getFrameRate?.(activePath))
      .then((frameRate) => {
        if (!cancelled && frameRate) {
          frameRateRef.current = frameRate;
        }
      })
      .catch((error) => console.error("Failed to read the clip's frame rate:", error));

    return () => {
      cancelled = true;
    };
  }, [activePath]);

  useEffect(() => {
    const cancelledRef = { cancelled: false };
    setGroup(null);
    loadGroup(cancelledRef);

    return () => {
      cancelledRef.cancelled = true;
    };
  }, [clip.path]);

  useEffect(() => {
    if (!group || typeof window.clipx?.onLocalClipIndexChanged !== "function") {
      return undefined;
    }

    return window.clipx.onLocalClipIndexChanged((event) => {
      if (event?.type === "removed" && event.clip?.path !== clip.path && group.files.some((file) => file.path === event.clip?.path)) {
        if (event.clip.path === activePath) {
          holdPosition(clip.path);
        }
        loadGroup();
      }
    });
  }, [group, activePath, shifts]);

  const getTime = useCallback(() => {
    const element = playerRef.current?.element;
    return element?.readyState > 0 ? element.currentTime + offset : null;
  }, [playerRef, offset]);

  function handleLoadedMetadata(nextDuration) {
    setDuration(nextDuration);
    const video = playerRef.current?.element;
    if (video?.videoWidth && video.videoHeight) {
      setVideoRatio(video.videoWidth / video.videoHeight);
    }
  }

  function seek(time) {
    playerRef.current?.seek(time - offset);
  }

  function handleKeyDown(e, { inPoint, outPoint, onSetIn, onSetOut }) {
    const time = getTime() ?? currentTime;
    if (e.key === "i") {
      onSetIn(Math.min(time, outPoint - 0.1));
    }
    if (e.key === "o") {
      onSetOut(Math.max(time, inPoint + 0.1));
    }
    if ((e.key === "," || e.key === ".") && !(e.repeat && playerRef.current?.element?.seeking)) {
      playerRef.current?.pause();
      const nextTime = getFrameStep(time - offset, e.key === "," ? -1 : 1, frameRateRef.current) + offset;
      seek(clamp(nextTime, inPoint, Math.max(inPoint, outPoint - LAST_FRAME_GAP)));
    }
  }

  return {
    group,
    mixTracks,
    mix,
    views,
    multiScreen,
    homePath,
    activePath,
    frontView,
    offset,
    screen,
    videoRatio,
    currentTime,
    getTime,
    timelineDuration: duration + offset,
    timelineLoaded: duration > 0 && Boolean(durations[clip.path] && durations[activePath]),
    holdPosition,
    handleLoadedMetadata,
    handleTimeUpdate: (time) => setCurrentTime(time + offset),
    handleKeyDown,
    seek,
  };
}

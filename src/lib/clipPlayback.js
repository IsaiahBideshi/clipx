import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { toClipxUrl, useTrackMix } from "./trackMix.js";
import { getHomeView, getScreenViews } from "./screenLayout.js";
import { buildMix, getMixTracks } from "../../electron/utils/audioMix.js";
import { getManifestFile } from "../../electron/utils/clipManifest.js";
import { getSectionEnd, getTrimRange, locateTime, resolveSections, toFileSections } from "./sections.js";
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

export function useClipPlayback(playerRef, clip, { sections: editedSections, levels, volume, muted }) {
  const isSavedClip = clip.collection === "saved";
  const [group, setGroup] = useState(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoRatio, setVideoRatio] = useState(16 / 9);
  const frameRateRef = useRef(DEFAULT_FRAME_RATE);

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
  const activePath = resolvePath(editedSections[0].screen);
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

  const timelineDuration = duration + offset;
  const sections = resolveSections(editedSections, timelineDuration);
  const shownSections = toFileSections(resolveSections(editedSections, duration ? timelineDuration : Infinity), offset);
  const fileSections = duration ? shownSections : [];
  const playerSections = shownSections.length ? shownSections : [{ start: 0, end: Infinity, at: offset }];

  function resolvePath(filePath) {
    return multiScreen && views.some((view) => view.path === filePath) ? filePath : homePath;
  }

  function holdPosition(nextScreenPath) {
    const nextPath = resolvePath(nextScreenPath);
    const player = playerRef.current;
    if (nextPath === activePath || !(player?.element?.readyState > 0)) {
      return;
    }

    player.resumeAt(player.currentTime, player.paused);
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

  const getTime = useCallback(() => playerRef.current?.currentTime ?? null, [playerRef]);

  function handleLoadedMetadata(nextDuration) {
    setDuration(nextDuration);
    const video = playerRef.current?.element;
    if (video?.videoWidth && video.videoHeight) {
      setVideoRatio(video.videoWidth / video.videoHeight);
    }
  }

  function seek(time) {
    playerRef.current?.seek(time);
  }

  function handleKeyDown(e, onTrim) {
    if (!duration) {
      return;
    }

    const time = getTime() ?? currentTime;
    const { position, gap } = locateTime(sections, time);
    if (e.key === "i" || e.key === "o") {
      const edge = e.key === "i" ? "start" : "end";
      const target = gap && edge === "end" ? position - 1 : position;
      onTrim(sections[target].index, edge, clamp(time, ...getTrimRange(sections, target, edge, timelineDuration)));
    }
    if ((e.key === "," || e.key === ".") && !(e.repeat && playerRef.current?.element?.seeking)) {
      playerRef.current?.pause();
      const direction = e.key === "," ? -1 : 1;
      const shown = locateTime(playerSections, time);
      const step = shown.gap ? direction / frameRateRef.current : getFrameStep(shown.source, direction, frameRateRef.current) - shown.source;
      const start = sections[0].at;
      seek(clamp(time + step, start, Math.max(start, getSectionEnd(sections[sections.length - 1]) - LAST_FRAME_GAP)));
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
    screen,
    videoRatio,
    currentTime,
    getTime,
    timelineDuration,
    sections,
    fileSections,
    playerSections,
    timelineLoaded: duration > 0 && Boolean(durations[clip.path] && durations[activePath]),
    holdPosition,
    handleLoadedMetadata,
    handleTimeUpdate: setCurrentTime,
    handleKeyDown,
    seek,
  };
}

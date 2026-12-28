import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { toClipxUrl, useTrackMix } from "./trackMix.js";
import { getHomeView, getScreenViews } from "./screenLayout.js";
import { buildMix, getMixTracks } from "../../electron/utils/audioMix.js";
import { getManifestFile } from "../../electron/utils/clipManifest.js";
import { getFrameSize, joinSections } from "../../electron/utils/clipSections.js";
import { CENTER_CROP, getFrameLength, getFrameTime, getSectionEnd, getTrimRange, locateTime, resolveSections, toFileSections } from "./sections.js";
import { getSoundTracks, useSoundPlayer } from "./sounds.js";
import { clamp, getFrameStep } from "./timeline.js";

const DEFAULT_FRAME_RATE = 60;
const LAST_FRAME_GAP = 0.01;

function useMediaInfo(paths) {
  const [files, setFiles] = useState({});
  const key = paths.join("|");

  useEffect(() => {
    let cancelled = false;
    const probes = paths.map((filePath) => {
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.onloadedmetadata = () => {
        if (!cancelled) {
          setFiles((current) => ({ ...current, [filePath]: { duration: probe.duration, width: probe.videoWidth, height: probe.videoHeight } }));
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

  return files;
}

export function useClipPlayback(playerRef, clip, { sections: editedSections, texts, levels, vertical = false, volume, muted }) {
  const isSavedClip = clip.collection === "saved";
  const [group, setGroup] = useState(null);
  const [currentTime, setCurrentTime] = useState(0);
  const frameRatesRef = useRef({});

  const mixTracks = useMemo(() => getMixTracks(getManifestFile(group?.manifest, clip.name)?.audioTracks), [group, clip.name]);
  const mix = useMemo(() => buildMix(mixTracks, levels), [mixTracks, levels]);
  const levelTracks = useMemo(() => [...mixTracks, ...getSoundTracks(texts)], [mixTracks, texts]);

  const views = useMemo(
    () => (group && !isSavedClip && group.files.some((file) => file.path === clip.path) ? getScreenViews(group.files) : []),
    [group, isSavedClip, clip.path]
  );
  const multiScreen = views.length > 1;
  const homePath = useMemo(() => (multiScreen && getHomeView(views, clip.path)?.path) || clip.path, [multiScreen, views, clip.path]);
  const files = useMediaInfo(multiScreen ? group.files.map((file) => file.path) : [clip.path]);
  const duration = files[clip.path]?.duration ?? 0;

  const sections = resolveSections(editedSections, duration).map(addFile);
  const { position, gap: inGap } = locateTime(sections, currentTime);
  const playheadPart = sections[position];
  const usedPaths = [...new Set(sections.map((part) => part.path))];
  const usedFiles = usedPaths.map((filePath) => files[filePath]).filter((file) => file?.width && file.height);
  const frame = getFrameSize(usedFiles.length ? usedFiles : [{ width: 1920, height: 1080 }], vertical);

  const shownSections = toFileSections(resolveSections(editedSections, duration || Infinity).map(addFile));
  const playerSections = (shownSections.length ? shownSections : [{ ...sections[0], start: 0, end: Infinity, at: sections[0].offset }])
    .map(({ start, end, at, speed, muted: silent, crop, path, offset }) => (
      { start, end, at, speed, muted: silent, crop: vertical ? crop : CENTER_CROP, offset, path, src: toClipxUrl(path) }
    ));
  const fileSections = duration
    ? shownSections.map(({ start, end, at, speed, muted: silent, crop, path, offset }) => (
      { start, end, at, speed, muted: silent, crop: vertical ? crop : CENTER_CROP, screen: getScreen({ path, offset }) }
    ))
    : [];

  const frameParts = joinSections(fileSections);

  const follow = useTrackMix(
    clip.path,
    { mix: isSavedClip ? null : mix, external: usedPaths.some((filePath) => filePath !== clip.path) },
    volume,
    muted
  );

  const sounds = useSoundPlayer(playerRef, texts, { sections: playerSections, levels, volume, muted });

  function addFile(part) {
    const path = resolvePath(part.screen);
    const fileDuration = files[path]?.duration;
    return { ...part, path, offset: duration && fileDuration ? duration - fileDuration : 0 };
  }

  function getScreen({ path, offset }) {
    return path === clip.path ? null : { path, shift: offset };
  }

  function getView(filePath) {
    return views.find((view) => view.path === filePath) || null;
  }

  function resolvePath(filePath) {
    return multiScreen && views.some((view) => view.path === filePath) ? filePath : homePath;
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
    usedPaths.forEach((filePath) => {
      Promise.resolve(frameRatesRef.current[filePath] ?? window.clipx?.getFrameRate?.(filePath))
        .then((frameRate) => {
          if (!cancelled && frameRate) {
            frameRatesRef.current[filePath] = frameRate;
          }
        })
        .catch((error) => console.error("Failed to read the clip's frame rate:", error));
    });

    return () => {
      cancelled = true;
    };
  }, [usedPaths.join("|")]);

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
        loadGroup();
      }
    });
  }, [group]);

  const getTime = useCallback(() => playerRef.current?.currentTime ?? null, [playerRef]);

  function getPicture() {
    const { position, gap } = locateTime(playerSections, getTime() ?? currentTime);
    const { element = null, paused = true } = playerRef.current ?? {};
    return { element, crop: playerSections[position].crop, vertical, gap, paused };
  }

  function getRate({ screen }) {
    return frameRatesRef.current[screen?.path ?? clip.path] ?? DEFAULT_FRAME_RATE;
  }

  function getSavedRate() {
    return Math.max(...(frameParts.length ? frameParts : [{ screen: null }]).map(getRate));
  }

  function seek(time) {
    playerRef.current?.seek(time);
  }

  function handleKeyDown(e, onTrim) {
    if (!duration) {
      return;
    }

    const time = getTime() ?? currentTime;
    const { position: index, gap } = locateTime(sections, time);
    if (e.key === "i" || e.key === "o") {
      const edge = e.key === "i" ? "start" : "end";
      const target = gap && edge === "end" ? index - 1 : index;
      onTrim(sections[target].index, edge, clamp(time, ...getTrimRange(sections, target, edge, duration)));
    }
    if ((e.key === "," || e.key === ".") && !(e.repeat && playerRef.current?.element?.seeking)) {
      playerRef.current?.pause();
      const direction = e.key === "," ? -1 : 1;
      const shown = locateTime(playerSections, time);
      const part = playerSections[shown.position];
      const frameRate = frameRatesRef.current[part.path] ?? DEFAULT_FRAME_RATE;
      const step = shown.gap ? direction / frameRate : (getFrameStep(shown.source, direction, frameRate) - shown.source) / part.speed;
      const start = sections[0].at;
      seek(clamp(time + step, start, Math.max(start, getSectionEnd(sections[sections.length - 1]) - LAST_FRAME_GAP)));
    }
  }

  return {
    group,
    levelTracks,
    mix,
    sounds,
    views,
    multiScreen,
    homePath,
    playheadPart,
    inGap,
    frontView: getView(playheadPart.path),
    screen: getScreen(playheadPart),
    mixedScreens: usedPaths.length > 1,
    frame,
    videoRatio: frame.width / frame.height,
    currentTime,
    getTime,
    getPicture,
    getFrameTime: (time = getTime()) => (time === null ? null : getFrameTime(frameParts, time, getRate, getSavedRate())),
    getFrameLength: (time) => getFrameLength(frameParts, time, getRate, getSavedRate()),
    duration,
    vertical,
    sections: usedPaths.length > 1 ? sections.map((part) => ({ ...part, label: getView(part.path)?.label })) : sections,
    fileSections,
    playerSections,
    timelineLoaded: duration > 0 && usedPaths.every((filePath) => files[filePath]),
    handlePartChange: (video, part) => follow(video, part.offset, part.muted),
    handleTimeUpdate: setCurrentTime,
    handleKeyDown,
    seek,
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { toClipxUrl, useTrackMix } from "./trackMix.js";
import { getHomeView, getScreenViews } from "./screenLayout.js";
import { buildMix, getLevelKey, getMixTracks } from "../../electron/utils/audioMix.js";
import { VIDEO_EXTENSIONS } from "../../electron/utils/videoExtensions.js";
import { getManifestFile } from "../../electron/utils/clipManifest.js";
import { getFrameSize, joinSections } from "../../electron/utils/clipSections.js";
import { CENTER_CROP, getFrameLength, getFrameTime, getSectionEnd, getTrimRange, leaveOutParts, locateTime, resolveSections, toFileSections } from "./sections.js";
import { getSoundTracks, useSoundPlayer } from "./sounds.js";
import { clamp, getFrameStep } from "./timeline.js";

const DEFAULT_FRAME_RATE = 60;
const LAST_FRAME_GAP = 0.01;

export function getFileTitle(filePath) {
  return filePath.split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
}

export function readMediaInfo(filePath, signal) {
  return new Promise((resolve) => {
    const probe = document.createElement("video");
    const finish = (info) => {
      probe.onerror = null;
      probe.removeAttribute("src");
      resolve(info);
    };
    probe.preload = "metadata";
    probe.onloadedmetadata = () => finish({ duration: probe.duration, width: probe.videoWidth, height: probe.videoHeight });
    probe.onerror = () => finish({ failed: true });
    probe.src = toClipxUrl(filePath);
    signal?.addEventListener("abort", () => finish(null), { once: true });
  });
}

export function isVideoFile({ name, type }) {
  return type.startsWith("video/") || VIDEO_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension));
}

export async function readClip(filePath) {
  const group = await window.clipx.getClipGroup(filePath);
  const primary = group?.files.find((file) => file.role === "primary");
  const path = primary?.path ?? filePath;
  const { duration, width } = await readMediaInfo(path);
  if (!width || !Number.isFinite(duration)) {
    throw new Error(`Couldn't open "${getFileTitle(path)}". It may be missing, or a kind of video ClipX can't play.`);
  }
  return { path, duration, screen: path === filePath ? null : filePath };
}

function useMediaInfo(paths) {
  const [files, setFiles] = useState({});

  useEffect(() => {
    const controller = new AbortController();
    paths.forEach((filePath) => {
      readMediaInfo(filePath, controller.signal).then((info) => {
        if (!controller.signal.aborted) {
          setFiles((current) => ({ ...current, [filePath]: info }));
        }
      });
    });
    return () => controller.abort();
  }, [paths.join("|")]);

  return files;
}

function useClipGroups(clipPaths) {
  const [groups, setGroups] = useState({});

  useEffect(() => {
    let cancelled = false;
    function load(clipPath) {
      window.clipx?.getClipGroup?.(clipPath)
        .then((group) => {
          if (!cancelled) {
            setGroups((current) => ({ ...current, [clipPath]: group }));
          }
        })
        .catch((error) => {
          console.error("Failed to load the clip's group:", error);
          if (!cancelled) {
            setGroups((current) => ({ [clipPath]: null, ...current }));
          }
        });
    }

    clipPaths.forEach(load);
    const stop = window.clipx?.onLocalClipIndexChanged?.((event) => {
      const { path, groupPath } = event?.clip ?? {};
      if (event?.type === "removed" && groupPath) {
        clipPaths.filter((clipPath) => clipPath !== path && clipPath.startsWith(`${groupPath}\\`)).forEach(load);
      }
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [clipPaths.join("|")]);

  return groups;
}

function getSource(clipPath, group, levels, { saved = false, added = false } = {}) {
  const addedPath = added ? clipPath : null;
  const tracks = getMixTracks(getManifestFile(group?.manifest, clipPath.split(/[\\/]/).pop())?.audioTracks);
  const views = group && !saved && group.files.some((file) => file.path === clipPath) ? getScreenViews(group.files) : [];
  const multiScreen = views.length > 1;
  return {
    path: clipPath,
    group,
    views: multiScreen ? views : [],
    multiScreen,
    homePath: (multiScreen && getHomeView(views, clipPath)?.path) || clipPath,
    files: multiScreen ? group.files.map((file) => file.path) : [clipPath],
    voiceTrack: tracks.find((track) => track.kind === "mic")?.index ?? 1,
    mix: saved ? null : buildMix(tracks, levels, addedPath),
    levelTracks: tracks.map((track) => ({ ...track, index: getLevelKey(track.index, addedPath) })),
  };
}

export function useClipPlayback(playerRef, clip, { sections: editedSections, texts, levels, vertical = false, volume, muted }) {
  const isSavedClip = clip.collection === "saved";
  const [currentTime, setCurrentTime] = useState(0);
  const frameRatesRef = useRef({});

  const clipPaths = [...new Set([clip.path, ...editedSections.map((section) => section.clip).filter(Boolean)])];
  const groups = useClipGroups(clipPaths);
  const sources = useMemo(
    () => Object.fromEntries(clipPaths.map((clipPath) => (
      [clipPath, getSource(clipPath, groups[clipPath] ?? null, levels, clipPath === clip.path ? { saved: isSavedClip } : { added: true })]
    ))),
    [clipPaths.join("|"), groups, levels, isSavedClip]
  );
  const main = sources[clip.path];
  const soundTracks = useMemo(() => getSoundTracks(texts), [texts]);
  const files = useMediaInfo(clipPaths.flatMap((clipPath) => sources[clipPath].files));
  const duration = files[clip.path]?.duration ?? 0;

  const sections = resolveSections(editedSections, duration).map(addFile);
  const { position, gap: inGap } = locateTime(sections, currentTime);
  const playheadPart = sections[position];
  const usedPaths = [...new Set(sections.map((part) => part.path))];
  const usedFiles = usedPaths.map((filePath) => files[filePath]).filter((file) => file?.width && file.height);
  const frame = getFrameSize(usedFiles.length ? usedFiles : [{ width: 1920, height: 1080 }], vertical);

  const shownSections = toFileSections(resolveSections(editedSections, duration || Infinity).map(addFile));
  const playableSections = leaveOutParts(shownSections, (part) => files[part.path]?.failed);
  const playerSections = (playableSections.length ? playableSections : [{ ...sections[0], start: 0, end: Infinity, at: sections[0].offset }])
    .map(({ start, end, at, speed, muted: silent, crop, path, sourcePath, offset }) => (
      { start, end, at, speed, muted: silent, crop: vertical ? crop : CENTER_CROP, offset, path, sourcePath, src: toClipxUrl(path) }
    ));
  const fileSections = duration
    ? shownSections.map((part) => {
      const { start, end, at, speed, muted: silent, crop } = part;
      const added = part.clip && { path: part.clip, mix: sources[part.clip].mix };
      return { start, end, at, clip: added, speed, muted: silent, crop: vertical ? crop : CENTER_CROP, screen: getScreen(part) };
    })
    : [];

  const frameParts = joinSections(fileSections);

  const follow = useTrackMix(
    clipPaths.map((clipPath) => (
      { path: clipPath, mix: sources[clipPath].mix, external: sections.some((part) => part.sourcePath === clipPath && part.path !== clipPath) }
    )),
    volume,
    muted
  );

  const sounds = useSoundPlayer(playerRef, texts, { sections: playerSections, levels, volume, muted });

  function addFile(part) {
    const { path: sourcePath, views, homePath } = sources[part.clip ?? clip.path];
    const path = views.some((view) => view.path === part.screen) ? part.screen : homePath;
    const [sourceDuration, fileDuration] = [files[sourcePath]?.duration, files[path]?.duration];
    return { ...part, path, sourcePath, offset: sourceDuration && fileDuration ? sourceDuration - fileDuration : 0 };
  }

  function getScreen({ path, sourcePath, offset }) {
    return path === sourcePath ? null : { path, shift: offset };
  }

  function getView({ path, sourcePath }) {
    return sources[sourcePath].views.find((view) => view.path === path) || null;
  }

  function getLabel(part) {
    const screens = new Set(sections.filter(({ sourcePath }) => sourcePath === part.sourcePath).map(({ path }) => path));
    const title = `${files[part.path]?.failed ? "Can't open " : ""}${getFileTitle(part.sourcePath)}`;
    return [clipPaths.length > 1 && title, screens.size > 1 && getView(part)?.label].filter(Boolean).join(" · ");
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

  const getTime = useCallback(() => playerRef.current?.currentTime ?? null, [playerRef]);

  function getPicture() {
    const { position, gap } = locateTime(playerSections, getTime() ?? currentTime);
    const { element = null, paused = true } = playerRef.current ?? {};
    return { element, crop: playerSections[position].crop, vertical, gap, paused };
  }

  function getRate({ screen, clip: added }) {
    return frameRatesRef.current[screen?.path ?? added?.path ?? clip.path] ?? DEFAULT_FRAME_RATE;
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
      onTrim(sections[target].index, edge, clamp(time, ...getTrimRange(sections, target, edge)));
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

  const targetPart = playheadPart.sourcePath === clip.path ? playheadPart : addFile({ clip: null, screen: null });

  return {
    main,
    soundTracks,
    sounds,
    getSource: (part) => sources[part.sourcePath],
    hasScreens: Object.values(sources).some(({ multiScreen }) => multiScreen),
    playheadPart,
    inGap,
    targetView: getView(targetPart),
    screen: getScreen(targetPart),
    mixedScreens: usedPaths.length > 1 || clipPaths.length > 1,
    merged: clipPaths.length > 1,
    frame,
    videoRatio: frame.width / frame.height,
    currentTime,
    getTime,
    getPicture,
    getFrameTime: (time = getTime()) => (time === null ? null : getFrameTime(frameParts, time, getRate, getSavedRate())),
    getFrameLength: (time) => getFrameLength(frameParts, time, getRate, getSavedRate()),
    duration,
    vertical,
    sections: sections.map((part) => ({ ...part, label: getLabel(part) })),
    fileSections,
    playerSections,
    timelineLoaded: duration > 0 && clipPaths.every((clipPath) => clipPath in groups) && usedPaths.every((filePath) => files[filePath]),
    handlePartChange: (video, part) => follow(part.sourcePath, video, part.offset, part.muted),
    handleTimeUpdate: setCurrentTime,
    handleKeyDown,
    seek,
  };
}

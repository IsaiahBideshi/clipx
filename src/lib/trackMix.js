import { useCallback, useEffect, useRef } from "react";

const DRIFT_SECONDS = 0.08;
const VIDEO_EVENTS = ["emptied", "play", "pause", "playing", "waiting", "seeking", "seeked", "ratechange", "timeupdate"];

export function toClipxUrl(filePath) {
  return `clipx://video?path=${encodeURIComponent(filePath)}`;
}

export function syncMedia(media, target, playing, rate, lead = 0) {
  if (media.readyState === 0) {
    return;
  }

  const inRange = target > -DRIFT_SECONDS && target < media.duration;
  const time = Math.max(0, Math.min(target, media.duration));
  if (!media.seeking && Math.abs(media.currentTime - time) > DRIFT_SECONDS) {
    const ahead = time + (playing ? lead * rate : 0);
    media.currentTime = ahead < media.duration ? ahead : time;
  }
  media.playbackRate = rate;
  if (playing && inRange && media.paused && !media.ended) {
    media.play().catch(() => {});
  } else if ((!playing || !inRange) && !media.paused) {
    media.pause();
  }
}

export function onVideoSync(video, sync) {
  VIDEO_EVENTS.forEach((name) => video.addEventListener(name, sync));
  return () => VIDEO_EVENTS.forEach((name) => video.removeEventListener(name, sync));
}

function createTrackMixer() {
  const context = new AudioContext();
  const videoGain = context.createGain();
  const limiter = new DynamicsCompressorNode(context, { threshold: 0, knee: 0, ratio: 20, attack: 0 });
  const master = context.createGain();
  videoGain.connect(context.destination);
  limiter.connect(master).connect(context.destination);

  let stems = [];
  let pending = [];
  let fallback = null;
  let settings = { mix: null, external: false, volume: 1, muted: false };
  let video = null;
  let place = { offset: 0, silent: false };
  let stopSync = () => {};
  const connected = new WeakSet();
  let closed = false;

  const isWanted = () => Boolean(settings.mix || settings.external);
  const isAudible = () => isWanted() && stems.length > 0;
  const isReady = ({ audio }) => audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && !audio.seeking;

  function sync() {
    if (!video || video.readyState === 0 || video.seeking) {
      [...stems, ...pending].forEach(({ audio }) => audio.pause());
      return;
    }
    const running = !video.paused && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
    const target = video.currentTime + place.offset;
    for (const { audio, lead } of stems) {
      syncMedia(audio, target, running && isAudible(), video.playbackRate, lead);
    }
    for (const { audio, lead } of pending) {
      syncMedia(audio, target, running && isWanted(), video.playbackRate, lead);
    }
    if (pending.length && pending.every(isReady)) {
      removeStems(stems);
      stems = pending;
      pending = [];
      apply();
    }
  }

  function apply() {
    if (fallback && settings.external && !stems.length && !pending.length) {
      pending = [createStem({ index: 1, path: fallback, fallback: true })];
    }
    videoGain.gain.value = isAudible() ? 0 : 1;
    master.gain.value = settings.muted || place.silent ? 0 : settings.volume;
    for (const stem of stems) {
      const mixVolume = settings.mix?.find((track) => track.index === stem.index)?.volume;
      stem.gain.gain.value = stem.fallback ? 1 : stem.index === 1 ? (settings.mix ? 0 : 1) : (mixVolume ?? 0);
    }
    if (isAudible()) {
      context.resume().catch(() => {});
    }
    sync();
  }

  function createStem(track) {
    const audio = new Audio();
    audio.crossOrigin = "anonymous";
    audio.preload = "auto";
    audio.src = toClipxUrl(track.path);
    const gain = new GainNode(context, { gain: 0 });
    context.createMediaElementSource(audio).connect(gain).connect(limiter);
    const stem = { index: track.index, fallback: Boolean(track.fallback), audio, gain, lead: 0, seekStart: 0 };
    audio.addEventListener("loadedmetadata", sync, { once: true });
    audio.addEventListener("canplay", sync);
    audio.addEventListener("error", () => {
      if (stem.fallback) {
        fallback = null;
      }
      if (pending.includes(stem)) {
        removeStems(pending);
        pending = [];
        apply();
      }
    });
    audio.addEventListener("seeking", () => {
      stem.seekStart = performance.now();
    });
    audio.addEventListener("seeked", () => {
      stem.lead = (performance.now() - stem.seekStart) / 1000;
      sync();
    });
    return stem;
  }

  function removeStems(list) {
    for (const { audio, gain } of list) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      gain.disconnect();
    }
  }

  function clearStems() {
    removeStems([...stems, ...pending]);
    stems = [];
    pending = [];
    fallback = null;
    apply();
  }

  return {
    follow(nextVideo, offset, silent) {
      if (video !== nextVideo) {
        stopSync();
        if (!connected.has(nextVideo)) {
          connected.add(nextVideo);
          context.createMediaElementSource(nextVideo).connect(videoGain);
        }
        video = nextVideo;
        stopSync = onVideoSync(video, sync);
      }
      place = { offset, silent };
      apply();
    },
    setSettings(nextSettings) {
      settings = nextSettings;
      apply();
    },
    setFallback(path) {
      if (closed) {
        return;
      }
      fallback = path;
      apply();
    },
    setStems(tracks) {
      if (closed) {
        return;
      }
      removeStems(pending);
      pending = tracks.map(createStem);
      sync();
    },
    close() {
      closed = true;
      stopSync();
      clearStems();
      context.close().catch(() => {});
    },
  };
}

function loadStems(player, clipPath) {
  const { mixer } = player;
  player.loaded = true;
  window.clipx.getCachedClipTracks(clipPath)
    .then((tracks) => {
      if (tracks || player.closed) {
        return tracks;
      }
      mixer.setFallback(clipPath);
      return window.clipx.extractClipTracks(clipPath);
    })
    .then((tracks) => !player.closed && mixer.setStems(tracks))
    .catch((error) => {
      console.error("Failed to load the clip's audio tracks:", error);
      player.loaded = false;
    });
}

export function useTrackMix(clips, volume, muted) {
  const playersRef = useRef(new Map());

  function closePlayers(isUsed) {
    playersRef.current.forEach((player, clipPath) => {
      if (!isUsed(clipPath)) {
        player.closed = true;
        player.mixer?.close();
        playersRef.current.delete(clipPath);
      }
    });
  }

  useEffect(() => () => closePlayers(() => false), []);

  useEffect(() => {
    const players = playersRef.current;
    closePlayers((clipPath) => clips.some(({ path }) => path === clipPath));
    for (const { path, mix, external } of clips) {
      const player = players.get(path) ?? {};
      players.set(path, player);
      if (!player.mixer && (mix || external)) {
        player.mixer = createTrackMixer();
        if (player.followed) {
          player.mixer.follow(...player.followed);
        }
      }
      player.mixer?.setSettings({ mix, external, volume, muted });
      if ((mix || external) && !player.loaded) {
        loadStems(player, path);
      }
    }
  }, [JSON.stringify(clips), volume, muted]);

  return useCallback((clipPath, video, offset, silent) => {
    const player = playersRef.current.get(clipPath) ?? {};
    playersRef.current.set(clipPath, player);
    player.followed = [video, offset, silent];
    player.mixer?.follow(video, offset, silent);
  }, []);
}

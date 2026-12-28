import { useEffect, useRef } from "react";
import { getSoundExtension, MAX_SOUND_BYTES, MAX_SOUND_SECONDS, SOUND_EXTENSIONS } from "../../electron/utils/clipSounds.js";
import { useItemFiles } from "./itemFiles.js";
import { getSectionEnd, locateTime } from "./sections.js";
import { toClipxUrl } from "./trackMix.js";

export const SOUND_TYPES = SOUND_EXTENSIONS.join(",");

const SAMPLE_RATE = 48000;
const PEAKS_PER_SECOND = 100;
const MAX_PEAKS = 6000;
const TOUCHING_SECONDS = 0.001;
const LOOKAHEAD_SECONDS = 1;
const DRIFT_SECONDS = 0.08;
const DRIFTING_SECONDS = 0.15;
const STALLED_MS = 100;

export function isSoundFile({ name }) {
  return Boolean(getSoundExtension(name));
}

export function getSoundTracks(texts) {
  const sounds = texts.filter(({ kind }) => kind === "sound");
  return [
    sounds.some(({ music }) => !music) && { index: "effects", name: "Sound effects", kind: "effects" },
    sounds.some(({ music }) => music) && { index: "music", name: "Music", kind: "music" },
  ].filter(Boolean);
}

export function getSoundGain({ music, volume }, levels) {
  const level = levels[music ? "music" : "effects"];
  return level?.muted ? 0 : (volume / 100) * ((level?.volume ?? 100) / 100);
}

export function getSavedSounds(texts, sections, levels) {
  if (!sections.length) {
    return [];
  }

  const start = sections[0].at;
  const end = getSectionEnd(sections[sections.length - 1]);
  return texts
    .filter((item) => item.kind === "sound" && Math.min(end, item.at + item.length) - Math.max(start, item.at) > TOUCHING_SECONDS)
    .map((item) => ({ item, gain: getSoundGain(item, levels) }))
    .filter(({ gain }) => gain > 0)
    .map(({ item: { src, name, at, from, length, fadeIn, fadeOut }, gain }) => ({
      path: new URL(src).searchParams.get("path"),
      name,
      at,
      from,
      length,
      gain,
      fadeIn: Math.min(fadeIn, length),
      fadeOut: Math.min(fadeOut, length),
    }));
}

export function getPeaks(channels, count) {
  const { length } = channels[0];
  return Array.from({ length: count }, (_value, index) => {
    const end = Math.floor(((index + 1) * length) / count);
    let peak = 0;
    for (const channel of channels) {
      for (let sample = Math.floor((index * length) / count); sample < end; sample += 1) {
        peak = Math.max(peak, Math.abs(channel[sample]));
      }
    }
    return Math.min(1, peak);
  });
}

function drawWave(peaks, duration) {
  const points = peaks.map((peak, index) => [(((index + 0.5) * duration) / peaks.length).toFixed(3), Math.max(0.02, peak).toFixed(2)]);
  return `M0 0${points.map(([x, y]) => `L${x} -${y}`).join("")}${points.reverse().map(([x, y]) => `L${x} ${y}`).join("")}Z`;
}

function decode(bytes) {
  return new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(bytes);
}

async function loadSound({ src, name }) {
  try {
    const response = await fetch(src);
    if (!response.ok) {
      throw new Error(`The sound couldn't be read (${response.status}).`);
    }
    const buffer = await decode(await response.arrayBuffer());
    const channels = Array.from({ length: buffer.numberOfChannels }, (_value, index) => buffer.getChannelData(index));
    const peaks = getPeaks(channels, Math.min(MAX_PEAKS, Math.ceil(buffer.duration * PEAKS_PER_SECOND)));
    return { buffer, wave: drawWave(peaks, buffer.duration) };
  } catch (error) {
    console.error(`Failed to load the sound "${name}":`, error);
    throw error;
  }
}

export async function importSound(file) {
  if (file.size > MAX_SOUND_BYTES) {
    throw new Error(`"${file.name}" is too big. Sounds can be up to 50 MB.`);
  }

  const buffer = await decode(await file.arrayBuffer()).catch(() => {
    throw new Error(`"${file.name}" isn't a sound ClipX can use. Try an MP3, WAV, OGG, M4A or FLAC.`);
  });
  if (buffer.duration > MAX_SOUND_SECONDS) {
    throw new Error(`"${file.name}" is too long. Sounds can be up to 10 minutes.`);
  }
  return toSoundItem(await window.clipx.saveSound({ bytes: new Uint8Array(await file.arrayBuffer()), name: file.name, duration: buffer.duration }));
}

export function toSoundItem({ path, name, duration }) {
  return { src: toClipxUrl(path), name, duration };
}

function createSoundPlayer() {
  const context = new AudioContext();
  const limiter = new DynamicsCompressorNode(context, { threshold: 0, knee: 0, ratio: 20, attack: 0 });
  const master = context.createGain();
  limiter.connect(master).connect(context.destination);
  const playing = new Map();

  function stop(key) {
    const { source, gain } = playing.get(key);
    playing.delete(key);
    source.stop();
    gain.disconnect();
  }

  function start(key, { at, from, length, ...fades }, buffer, zero) {
    const fadeIn = Math.min(fades.fadeIn, length);
    const fadeOut = Math.min(fades.fadeOut, length);
    const begin = zero + at;
    const end = begin + length;
    const now = Math.max(context.currentTime, begin);
    const source = new AudioBufferSourceNode(context, { buffer });
    const opening = context.createGain();
    const closing = context.createGain();
    const gain = context.createGain();
    if (fadeIn > 0 && now < begin + fadeIn) {
      opening.gain.setValueAtTime((now - begin) / fadeIn, now);
      opening.gain.linearRampToValueAtTime(1, begin + fadeIn);
    }
    if (fadeOut > 0) {
      const fadeStart = Math.max(now, end - fadeOut);
      closing.gain.setValueAtTime(Math.min(1, (end - fadeStart) / fadeOut), fadeStart);
      closing.gain.linearRampToValueAtTime(0, end);
    }
    source.connect(opening).connect(closing).connect(gain).connect(limiter);
    source.start(now, from + now - begin, end - now);
    playing.set(key, { source, gain, zero, inSyncAt: context.currentTime });
  }

  return {
    update({ time, running, items, files, levels, volume, muted }) {
      const zero = context.currentTime - time - (context.outputLatency || 0);
      const wanted = new Map();
      if (running) {
        items.forEach((item, index) => {
          const buffer = item.kind === "sound" && files[item.src]?.buffer;
          if (buffer && time > item.at - LOOKAHEAD_SECONDS && time < item.at + item.length - TOUCHING_SECONDS) {
            wanted.set(JSON.stringify([index, item.src, item.at, item.from, item.length, item.fadeIn, item.fadeOut]), { item, buffer });
          }
        });
      }

      for (const [key, sound] of playing) {
        if (Math.abs(sound.zero - zero) <= DRIFT_SECONDS) {
          sound.inSyncAt = context.currentTime;
        }
        if (!wanted.has(key) || context.currentTime - sound.inSyncAt > DRIFTING_SECONDS) {
          stop(key);
        }
      }
      master.gain.value = muted ? 0 : volume;
      for (const [key, { item, buffer }] of wanted) {
        if (!playing.has(key)) {
          if (zero + item.at + item.length - context.currentTime <= TOUCHING_SECONDS) {
            continue;
          }
          start(key, item, buffer, zero);
        }
        playing.get(key).gain.gain.value = getSoundGain(item, levels);
      }
      if (wanted.size && context.state === "suspended") {
        context.resume().catch(() => {});
      }
    },
    close() {
      [...playing.keys()].forEach(stop);
      context.close().catch(() => {});
    },
  };
}

export function useSoundPlayer(playerRef, texts, { sections, levels, volume, muted }) {
  const files = useItemFiles(texts, "sound", loadSound);
  const settingsRef = useRef(null);
  const hasSounds = texts.some(({ kind }) => kind === "sound");

  useEffect(() => {
    settingsRef.current = { items: texts, files, sections, levels, volume, muted };
  });

  useEffect(() => {
    if (!hasSounds) {
      return undefined;
    }

    const sounds = createSoundPlayer();
    let frame = 0;
    let lastTime = null;
    let movedAt = -Infinity;
    function update() {
      const player = playerRef.current;
      const element = player?.element;
      if (element) {
        const time = player.currentTime;
        const now = performance.now();
        if (lastTime !== null && time !== lastTime) {
          movedAt = now;
        }
        lastTime = time;
        const ready = locateTime(settingsRef.current.sections, time).gap || (!element.seeking && element.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA);
        sounds.update({ ...settingsRef.current, time, running: !player.paused && ready && now - movedAt < STALLED_MS });
      }
      frame = requestAnimationFrame(update);
    }

    update();
    return () => {
      cancelAnimationFrame(frame);
      sounds.close();
    };
  }, [hasSounds]);

  return files;
}

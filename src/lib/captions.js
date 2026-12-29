import { useEffect, useRef, useState } from "react";

import { getIpcErrorMessage } from "./ipcErrors.js";
import { clamp } from "./timeline.js";

const PHRASE_GAP = 0.6;
const MIN_CAPTION_SECONDS = 1;
const LINGER_SECONDS = 0.3;
const MAX_CAPTION_LETTERS = 42;
const PUNCTUATION_BONUS = 15;

function getText(words) {
  return words.map(({ text }) => text).join("").trim();
}

export function getCaptionClips(parts, getTrack) {
  const heard = parts.filter((part) => !part.muted);
  return [...new Set(heard.map((part) => part.sourcePath))].map((path) => {
    const own = heard.filter((part) => part.sourcePath === path);
    return { path, track: getTrack(own[0]), ranges: own.map(({ start, end }) => ({ start, end })) };
  });
}

export function getSpokenWords(clips, parts) {
  return parts.filter((part) => !part.muted).flatMap((part) => {
    const words = clips.find(({ path }) => path === part.sourcePath)?.words ?? [];
    const toTimeline = (time) => part.at + (clamp(time, part.start, part.end) - part.start) / part.speed;
    return words
      .filter(({ start }) => start >= part.start && start < part.end)
      .map(({ text, start, end }) => ({ text, part: part.index, at: toTimeline(start), end: toTimeline(end) }));
  });
}

function getPhrases(words) {
  const phrases = [];
  for (const word of words) {
    const phrase = phrases[phrases.length - 1];
    const last = phrase?.[phrase.length - 1];
    const isSentenceEnd = last && /[.!?…]$/.test(last.text.trim()) && last.end - phrase[0].at >= MIN_CAPTION_SECONDS;
    if (!last || last.part !== word.part || isSentenceEnd || word.at - last.end >= PHRASE_GAP) {
      phrases.push([word]);
    } else {
      phrase.push(word);
    }
  }
  return phrases;
}

function splitPhrase(words) {
  if (words.length < 2 || getText(words).length <= MAX_CAPTION_LETTERS) {
    return [words];
  }

  const getScore = (count) => {
    const [left, right] = [getText(words.slice(0, count)), getText(words.slice(count))];
    return Math.abs(left.length - right.length) - (/[.,!?;:…]$/.test(left) ? PUNCTUATION_BONUS : 0);
  };
  const counts = words.slice(1).map((_word, index) => index + 1);
  const best = counts.reduce((lowest, count) => (getScore(count) < getScore(lowest) ? count : lowest));
  return [...splitPhrase(words.slice(0, best)), ...splitPhrase(words.slice(best))];
}

export function toCaptions(words, end) {
  return getPhrases(words).flatMap(splitPhrase).map((group, index, groups) => {
    const { at } = group[0];
    const spoken = group[group.length - 1].end;
    const next = groups[index + 1]?.[0].at ?? end;
    return { text: getText(group), at, length: Math.min(next, Math.max(spoken + LINGER_SECONDS, at + MIN_CAPTION_SECONDS)) - at };
  });
}

export function useCaptions() {
  const [progress, setProgress] = useState(null);
  const [message, setMessage] = useState(null);
  const [installed, setInstalled] = useState(true);
  const jobRef = useRef(null);

  function cancel() {
    const id = jobRef.current;
    jobRef.current = null;
    setProgress(null);
    if (id) {
      window.clipx.cancelCaptions(id);
    }
  }

  useEffect(() => {
    window.clipx.areCaptionsInstalled().then(setInstalled).catch((error) => console.error("Failed to check for the captions download:", error));
    const stop = window.clipx.onCaptionsProgress(({ id, percent, rendering }) => {
      if (id === jobRef.current) {
        setProgress({ percent, listening: rendering });
        setInstalled((current) => current || rendering);
      }
    });
    return () => {
      stop();
      cancel();
    };
  }, []);

  async function start(clips, onWords) {
    const id = crypto.randomUUID();
    jobRef.current = id;
    setMessage(null);
    setProgress({ percent: 0, listening: installed });
    try {
      const results = clips.length ? await window.clipx.createCaptions({ id, clips }) : [];
      if (id === jobRef.current) {
        setMessage({ text: onWords(results) });
      }
    } catch (error) {
      if (id === jobRef.current) {
        console.error("Failed to make captions:", error);
        setMessage({ failed: true, text: getIpcErrorMessage(error) || "Couldn't make captions for this clip. Try again." });
      }
    } finally {
      if (id === jobRef.current) {
        jobRef.current = null;
        setProgress(null);
      }
    }
  }

  return { progress, message, installed, start, cancel };
}

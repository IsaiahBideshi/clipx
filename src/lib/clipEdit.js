import { useEffect, useRef, useState } from "react";

const MAX_UNDO_STEPS = 100;

export function createEdit({ start = 0, end = null, screen = null, levels = {} } = {}) {
  return { version: 1, sections: [{ start, end, screen, moved: 0 }], levels, vertical: false, texts: [] };
}

export function hasEdits(edit) {
  return (
    edit.sections.length > 1 ||
    edit.sections.some(({ start, end, clip, screen, speed = 1, muted = false }) => start > 0 || end !== null || Boolean(clip) || screen !== null || speed !== 1 || muted) ||
    Boolean(edit.vertical) ||
    edit.texts.length > 0 ||
    Object.values(edit.levels).some((level) => level.muted || (level.volume ?? 100) !== 100)
  );
}

export function createDraft(stored) {
  return { ...createEdit(), ...stored, details: { title: "", tags: [], visibility: "public", ...stored?.details } };
}

export function hasDraftChanges(draft) {
  const { title, game, tags, visibility } = draft.details;
  return hasEdits(draft) || title !== "" || game !== undefined || tags.length > 0 || visibility !== "public";
}

export function createHistory(edit) {
  return { past: [], present: edit, future: [], press: null };
}

export function pushEdit(history, edit, press = null) {
  if (JSON.stringify(edit) === JSON.stringify(history.present)) {
    return history;
  }

  const sameDrag = press !== null && history.press === press;
  const before = history.past[history.past.length - 1];
  if (sameDrag && JSON.stringify(edit) === JSON.stringify(before)) {
    return { past: history.past.slice(0, -1), present: before, future: [], press: null };
  }

  return {
    past: sameDrag ? history.past : [...history.past, history.present].slice(-MAX_UNDO_STEPS),
    present: edit,
    future: [],
    press,
  };
}

export function undoEdit(history) {
  if (!history.past.length) {
    return history;
  }

  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
    press: null,
  };
}

export function redoEdit(history) {
  if (!history.future.length) {
    return history;
  }

  return {
    past: [...history.past, history.present],
    present: history.future[0],
    future: history.future.slice(1),
    press: null,
  };
}

export function useEditHistory(initialEdit) {
  const [history, setHistory] = useState(() => createHistory(initialEdit));
  const pressRef = useRef(null);

  useEffect(() => {
    function onPress() {
      pressRef.current = {};
    }

    function onRelease() {
      pressRef.current = null;
    }

    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("pointerup", onRelease, true);
    window.addEventListener("pointercancel", onRelease, true);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("pointerup", onRelease, true);
      window.removeEventListener("pointercancel", onRelease, true);
    };
  }, []);

  return {
    history,
    edit: history.present,
    change(update, press = pressRef.current) {
      setHistory((current) => pushEdit(current, update(current.present), press));
    },
    undo: () => setHistory(undoEdit),
    redo: () => setHistory(redoEdit),
  };
}

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { createDraft, hasDraftChanges } from "./clipEdit.js";

const SAVE_DELAY_MS = 400;
const EMPTY_DRAFT = createDraft();

export function useClipDraft(clipPath, renamedFrom = null) {
  const [current, setCurrent] = useState({ path: null, draft: EMPTY_DRAFT, changed: false });
  const [status, setStatus] = useState(null);
  const pendingRef = useRef(null);
  const loaded = current.path === clipPath;

  function save() {
    const pending = pendingRef.current;
    if (!pending) {
      return;
    }

    pendingRef.current = null;
    const changed = hasDraftChanges(pending.draft);
    window.clipx.saveClipDraft(pending.path, changed ? pending.draft : null)
      .then(() => setStatus(changed ? "saved" : null))
      .catch((error) => {
        console.error("Failed to save the clip's draft:", error);
        setStatus("failed");
      });
  }

  useEffect(() => {
    if (!current.changed) {
      return undefined;
    }

    pendingRef.current = current;
    const timer = setTimeout(save, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [current]);

  useLayoutEffect(() => {
    if (renamedFrom && current.path === renamedFrom && current.changed) {
      pendingRef.current = { ...current, path: clipPath };
    }
  }, [clipPath, renamedFrom]);

  useEffect(() => save, [clipPath]);

  useEffect(() => {
    if (!clipPath) {
      return undefined;
    }

    let cancelled = false;
    Promise.resolve(window.clipx?.getClipDraft?.(clipPath))
      .catch((error) => {
        console.error("Failed to load the clip's draft:", error);
        return null;
      })
      .then((draft) => {
        if (!cancelled) {
          setCurrent({ path: clipPath, draft: createDraft(draft), changed: false });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [clipPath]);

  function updateDraft(update) {
    if (!clipPath) {
      return;
    }

    setCurrent((latest) => (latest.path === clipPath ? { ...latest, draft: { ...latest.draft, ...update(latest.draft) }, changed: true } : latest));
  }

  return {
    loaded,
    draft: loaded ? current.draft : EMPTY_DRAFT,
    status,
    updateDraft,
    updateDetails: (patch) => updateDraft((draft) => ({ details: { ...draft.details, ...patch } })),
  };
}

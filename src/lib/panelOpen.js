import { useEffect, useState } from "react";

const openPanels = {};

export function usePanelOpen(name) {
  const storageKey = `clipx:panelOpen:${name}`;
  const [open, setOpen] = useState(openPanels[name] ?? false);

  useEffect(() => {
    if (name in openPanels) {
      return;
    }

    Promise.resolve(window.clipx?.authStorageGet?.(storageKey))
      .catch(() => null)
      .then((stored) => {
        openPanels[name] ??= stored === "true";
        setOpen(openPanels[name]);
      });
  }, [name, storageKey]);

  function toggle() {
    openPanels[name] = !open;
    setOpen(!open);
    window.clipx?.authStorageSet?.(storageKey, String(!open))?.catch((error) => {
      console.error(`Failed to save whether the ${name} panel is open:`, error);
    });
  }

  return [open, toggle];
}

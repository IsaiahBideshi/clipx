import { useEffect, useRef, useState } from "react";

export function useItemFiles(items, kind, load, release = () => {}) {
  const [files, setFiles] = useState({});
  const loadsRef = useRef(new Map());

  useEffect(() => {
    const loads = loadsRef.current;
    const used = new Map(items.filter((item) => item.kind === kind).map((item) => [item.src, item]));
    for (const [src, loading] of loads) {
      if (!used.has(src)) {
        loads.delete(src);
        loading.then(release);
        setFiles(({ [src]: _unused, ...left }) => left);
      }
    }
    for (const [src, item] of used) {
      if (!loads.has(src)) {
        const loading = load(item).catch(() => ({ failed: true }));
        loads.set(src, loading);
        loading.then((file) => {
          if (loads.get(src) === loading) {
            setFiles((current) => ({ ...current, [src]: file }));
          }
        });
      }
    }
  }, [items]);

  return files;
}

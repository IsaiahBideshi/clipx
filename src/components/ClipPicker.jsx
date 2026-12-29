import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button, TextField } from "@mui/material";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import ClipCard from "./ClipCard.jsx";
import { readClip } from "../lib/clipPlayback.js";
import { fetchLocalOptions } from "../lib/localOptions.js";
import { useBackdropClose } from "../lib/modalClose.js";
import "./clipgrid.css";
import "./clippicker.css";

const PAGE_SIZE = 24;
const TYPING_PAUSE_MS = 300;

export default function ClipPicker({ added, onAdd, onClose }) {
  const [input, setInput] = useState("");
  const [name, setName] = useState("");
  const [picked, setPicked] = useState([]);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState(null);
  const backdropProps = useBackdropClose(onClose, true);
  const { data: options } = useQuery({ queryKey: ["localFiles", "options"], queryFn: fetchLocalOptions });
  const rootPath = String(options?.clipsFolder || "").replace(/[\\/]+$/, "");
  const { data, error, isFetching, hasNextPage, fetchNextPage } = useInfiniteQuery({
    queryKey: ["localFiles", "clips", "picker", rootPath, name],
    queryFn: ({ pageParam }) => window.clipx.listLocalClips({ rootPath, collection: "source", filters: { name, sort: "newest" }, limit: PAGE_SIZE, cursor: pageParam }),
    initialPageParam: null,
    getNextPageParam: (page) => (page.hasMore ? page.nextCursor : undefined),
    enabled: Boolean(rootPath),
    gcTime: 0,
  });
  const clips = data?.pages.flatMap((page) => page.clips) ?? [];

  useEffect(() => {
    const timer = setTimeout(() => setName(input.trim()), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    const root = document.getElementById("root");
    root.inert = true;
    return () => {
      root.inert = false;
    };
  }, []);

  useEffect(() => {
    function onKeyDown(e) {
      e.stopPropagation();
      if (e.code === "Escape") onClose();
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  function toggle({ path }) {
    setAddError(null);
    setPicked((current) => (current.includes(path) ? current.filter((item) => item !== path) : [...current, path]));
  }

  async function add() {
    setAdding(true);
    try {
      onAdd(await Promise.all(picked.map(readClip)));
    } catch (error) {
      console.error("Failed to add clips:", error);
      setAddError(error.message);
      setAdding(false);
    }
  }

  return createPortal(
    <div className="delete-modal" {...backdropProps}>
      <div className="delete-modal-content clip-picker" role="dialog" aria-modal="true" aria-labelledby="clip-picker-title">
        <div className="clip-picker-header">
          <h3 id="clip-picker-title">Add clips</h3>
          <TextField
            autoFocus
            size="small"
            type="search"
            placeholder="Search by name"
            value={input}
            slotProps={{ htmlInput: { "aria-label": "Search your clips by name" } }}
            onChange={(e) => setInput(e.target.value)}
          />
        </div>

        <div className="clip-picker-list">
          <div className="clip-picker-grid">
            {clips.map((clip) => {
              const order = picked.indexOf(clip.path) + 1;
              return (
                <button key={clip.path} type="button" className="clip-picker-item" aria-pressed={order > 0} onClick={() => toggle(clip)}>
                  <ClipCard clip={clip} baseFolder={rootPath} added={added.includes(clip.path)} />
                  {order > 0 && <span className="clip-picker-order">{order}</span>}
                </button>
              );
            })}
          </div>
          <div role="status">
            {isFetching && <p className="part-options-note">Loading clips...</p>}
            {!isFetching && !error && !clips.length && <p className="part-options-note">No clips found.</p>}
            {!isFetching && error && <p className="part-options-error">Couldn't load your clips.</p>}
          </div>
          {(hasNextPage || error) && !isFetching && (
            <Button fullWidth size="small" onClick={() => fetchNextPage()}>{error ? "Try again" : "Show more"}</Button>
          )}
        </div>

        <div className="clip-picker-actions">
          {addError
            ? <p className="part-options-error" role="alert">{addError}</p>
            : <p className="part-options-note">You can also drop video files on the editor.</p>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="contained" disabled={!picked.length} loading={adding} onClick={add}>
            {picked.length > 1 ? `Add ${picked.length} clips` : "Add clip"}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}

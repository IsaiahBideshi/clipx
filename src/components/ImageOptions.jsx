import { useEffect, useState } from "react";
import { Button, Slider, TextField } from "@mui/material";
import { useInfiniteQuery } from "@tanstack/react-query";
import AddPhotoAlternateIcon from "@mui/icons-material/AddPhotoAlternate";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import { IMAGE_TYPES } from "../lib/images.js";
import { TEXT_SIZES } from "../lib/texts.js";

const TYPING_PAUSE_MS = 500;
const [MIN_SIZE, MAX_SIZE] = TEXT_SIZES.image;

function GifSearch({ onAdd }) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const { data, error, isFetching, hasNextPage, fetchNextPage } = useInfiniteQuery({
    queryKey: ["gifs", query],
    queryFn: async ({ pageParam }) => {
      const page = await window.clipx.searchGifs(query, pageParam);
      if (page.error) {
        throw new Error(page.error);
      }
      return page;
    },
    initialPageParam: 1,
    getNextPageParam: (page) => page.nextPage,
    retry: false,
  });
  const gifs = data?.pages.flatMap((page) => page.gifs) ?? [];

  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim().toLowerCase()), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [input]);

  return (
    <div className="gif-search">
      <h5>GIFs</h5>
      <TextField
        fullWidth
        size="small"
        type="search"
        placeholder="Search KLIPY"
        value={input}
        slotProps={{ htmlInput: { "aria-label": "Search KLIPY for GIFs", maxLength: 100 } }}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            setQuery(input.trim().toLowerCase());
          } else if (e.key === "Escape") {
            e.target.blur();
          }
        }}
      />
      <div className="gif-search-results">
        {gifs.map((gif, index) => (
          <button key={`${gif.id}-${index}`} type="button" title={gif.name} aria-label={`Add ${gif.name}`} onClick={() => onAdd(gif)}>
            <img src={gif.preview} alt="" loading="lazy" style={{ aspectRatio: gif.ratio }} />
          </button>
        ))}
      </div>
      <div role="status">
        {isFetching && <p className="part-options-note">Loading GIFs...</p>}
        {!isFetching && !error && !gifs.length && <p className="part-options-note">No GIFs found for "{query}".</p>}
        {!isFetching && error && <p className="part-options-error">{error.message}</p>}
      </div>
      {(hasNextPage || error) && !isFetching && (
        <Button fullWidth size="small" onClick={() => fetchNextPage()}>{error ? "Try again" : "Show more"}</Button>
      )}
      <p className="part-options-note">Powered by KLIPY</p>
    </div>
  );
}

function blurControls() {
  if (!document.activeElement?.matches("input[type=search]")) {
    document.activeElement?.blur();
  }
}

export default function ImageOptions({ item, error, onFiles, onAdd, onChange, onDelete }) {
  return (
    <div className="part-options" onClick={blurControls}>
      <Button component="label" fullWidth variant="outlined" size="small" startIcon={<AddPhotoAlternateIcon />} sx={{ textTransform: "none" }}>
        Add image or GIF
        <input
          hidden
          multiple
          type="file"
          accept={IMAGE_TYPES}
          onChange={(e) => {
            onFiles([...e.target.files]);
            e.target.value = "";
          }}
        />
      </Button>
      {error && <p className="part-options-error" role="alert">{error}</p>}
      {!item && <p className="part-options-note">You can also drop files on the video or the timeline, or paste a picture with Ctrl + V.</p>}

      {item && (
        <>
          <div className="text-options-heading image-options-heading">
            <p className="eyebrow" title={item.name}>{item.name}</p>
            <Button size="small" color="error" startIcon={<DeleteOutlineIcon />} onClick={onDelete}>Delete</Button>
          </div>
          <h5>Size</h5>
          <Slider
            size="small"
            min={MIN_SIZE * 100}
            max={MAX_SIZE * 100}
            value={item.size * 100}
            aria-label="Image size"
            onChange={(_event, value) => onChange({ size: value / 100 })}
          />
        </>
      )}

      <GifSearch onAdd={onAdd} />
    </div>
  );
}

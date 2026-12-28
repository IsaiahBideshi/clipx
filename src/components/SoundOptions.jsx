import { useEffect, useRef, useState } from "react";
import { Button, IconButton, InputAdornment, Slider, TextField, ToggleButton, ToggleButtonGroup, Tooltip } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import MusicNoteIcon from "@mui/icons-material/MusicNote";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import { SOUND_TYPES, toSoundItem } from "../lib/sounds.js";
import { formatTimecode } from "../lib/timeline.js";

const MAX_FADE_SECONDS = 5;

function SoundSearch() {
  const [query, setQuery] = useState("");
  const search = () => query.trim() && window.clipx.openSoundSearch(query);

  return (
    <>
      <h5>Find sounds</h5>
      <TextField
        fullWidth
        size="small"
        type="search"
        placeholder="Search Myinstants"
        value={query}
        slotProps={{
          htmlInput: { "aria-label": "Search Myinstants for sounds", maxLength: 100 },
          input: {
            endAdornment: (
              <InputAdornment position="end">
                <Tooltip title="Search in your browser">
                  <span>
                    <IconButton size="small" edge="end" aria-label="Search in your browser" disabled={!query.trim()} onClick={search}>
                      <OpenInNewIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
              </InputAdornment>
            ),
          },
        }}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            search();
          } else if (e.key === "Escape") {
            e.target.blur();
          }
        }}
      />
      <p className="part-options-note">Opens in your browser. Download a sound there, then drop the file here.</p>
    </>
  );
}

function SoundList({ volume, onAdd }) {
  const { data: sounds = [], error, refetch } = useQuery({ queryKey: ["sounds"], queryFn: () => window.clipx.listSounds(), staleTime: 0 });
  const [playing, setPlaying] = useState(null);
  const audioRef = useRef(null);

  function stop() {
    audioRef.current?.pause();
    audioRef.current = null;
    setPlaying(null);
  }

  function play(sound) {
    stop();
    const audio = new Audio(toSoundItem(sound).src);
    audio.volume = volume;
    audio.onended = stop;
    audio.play().catch((playError) => {
      if (audioRef.current === audio) {
        console.error("Failed to play a sound:", playError);
        stop();
      }
    });
    audioRef.current = audio;
    setPlaying(sound.file);
  }

  async function remove({ file }) {
    if (playing === file) {
      stop();
    }
    await window.clipx.removeSound(file).catch((removeError) => console.error("Failed to remove a sound:", removeError));
    refetch();
  }

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
    }
  }, [volume]);

  useEffect(() => () => audioRef.current?.pause(), []);

  return (
    <>
      <h5>My sounds</h5>
      {error && <p className="part-options-error" role="alert">Couldn't load your sounds.</p>}
      {!error && !sounds.length && <p className="part-options-note">Sounds you add are kept here to use in any clip.</p>}
      <ul className="sound-list">
        {sounds.map((sound) => (
          <li key={sound.file}>
            <IconButton size="small" aria-label={playing === sound.file ? `Stop ${sound.name}` : `Play ${sound.name}`} onClick={() => (playing === sound.file ? stop() : play(sound))}>
              {playing === sound.file ? <StopIcon fontSize="small" /> : <PlayArrowIcon fontSize="small" />}
            </IconButton>
            <span className="sound-list-name" title={sound.name}>{sound.name}</span>
            <span className="sound-list-length">{formatTimecode(sound.duration)}</span>
            <Tooltip title="Add at the playhead">
              <IconButton
                size="small"
                aria-label={`Add ${sound.name} at the playhead`}
                onClick={() => {
                  stop();
                  onAdd(toSoundItem(sound));
                }}
              >
                <AddIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Remove from My sounds">
              <IconButton size="small" aria-label={`Remove ${sound.name} from My sounds`} onClick={() => remove(sound)}>
                <CloseIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </li>
        ))}
      </ul>
    </>
  );
}

function SoundSettings({ item, onChange, onDelete }) {
  const longestFade = Math.min(MAX_FADE_SECONDS, item.length);
  const fades = [{ key: "fadeIn", label: "Fade in" }, { key: "fadeOut", label: "Fade out" }];

  return (
    <>
      <div className="text-options-heading image-options-heading">
        <p className="eyebrow" title={item.name}>{item.name}</p>
        <Button size="small" color="error" startIcon={<DeleteOutlineIcon />} onClick={onDelete}>Delete</Button>
      </div>
      <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-label="Kind of sound" value={item.music} onChange={(_event, music) => music !== null && onChange({ music })}>
        <ToggleButton value={false}>Sound effect</ToggleButton>
        <ToggleButton value>Music</ToggleButton>
      </ToggleButtonGroup>
      <h5>Volume <span>{item.volume}%</span></h5>
      <Slider size="small" min={0} max={200} step={5} value={item.volume} aria-label="Sound volume" onChange={(_event, volume) => onChange({ volume })} />
      {fades.map(({ key, label }) => (
        <div key={key}>
          <h5>{label} <span>{Math.min(item[key], longestFade).toFixed(1)} s</span></h5>
          <Slider size="small" min={0} max={longestFade} step={0.1} value={Math.min(item[key], longestFade)} aria-label={label} onChange={(_event, value) => onChange({ [key]: value })} />
        </div>
      ))}
    </>
  );
}

export default function SoundOptions({ item, error, volume, onFiles, onAdd, onChange, onDelete, children }) {
  return (
    <div
      className="part-options sound-options"
      onClick={() => {
        if (!document.activeElement?.matches("input[type=search]")) {
          document.activeElement?.blur();
        }
      }}
    >
      <Button component="label" fullWidth variant="outlined" size="small" startIcon={<MusicNoteIcon />} sx={{ textTransform: "none" }}>
        Add sound or music
        <input
          hidden
          multiple
          type="file"
          accept={SOUND_TYPES}
          onChange={(e) => {
            onFiles([...e.target.files]);
            e.target.value = "";
          }}
        />
      </Button>
      {error && <p className="part-options-error" role="alert">{error}</p>}
      {item && <SoundSettings item={item} onChange={onChange} onDelete={onDelete} />}
      {children}
      <SoundSearch />
      <SoundList volume={volume} onAdd={onAdd} />
    </div>
  );
}

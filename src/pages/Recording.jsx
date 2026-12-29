import './settings.css';
import './recording.css';
import '../components/clipgrid.css';

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Autocomplete from "@mui/material/Autocomplete";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Slider from "@mui/material/Slider";
import TextField from "@mui/material/TextField";
import CloseIcon from "@mui/icons-material/Close";
import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";

import { getOptions } from "./Settings.jsx";
import { useAuthSession } from "../lib/authSession.js";
import { toAccelerator } from "../lib/hotkeys.js";
import { getClippingStatusLabel, useClippingState } from "../lib/clippingState.js";
import { useBackdropClose } from "../lib/modalClose.js";
import TrackIcon from "../components/TrackIcon.jsx";
import {
  MAX_BITRATE_MBPS,
  MAX_CLIP_SECONDS,
  MAX_RECORD_VOLUME,
  MIN_BITRATE_MBPS,
  MIN_CLIP_SECONDS,
  QUALITY_FPS,
  QUALITY_HEIGHTS,
  clampBitrate,
  clampClipSeconds,
  describeRecorders,
  estimateLoad,
  findMicrophone,
  getEnabledScreens,
  getRecordingOptions,
  planRecorders,
} from "../../electron/utils/recordingPlan.js";

const MAP_SCREEN_HEIGHT = 170;
const MICROPHONE_REFRESH_MS = 2000;
const STATUS_TONES = { ready: "on", error: "error", installing: "busy", starting: "busy" };
const RECORD_BUTTON_LABELS = {
  starting: "Starting Recording...",
  on: "Stop Recording",
  paused: "Stop Recording",
  stopping: "Saving Recording...",
};

function formatHeight(height) {
  return height === 2160 ? "4K" : `${height}p`;
}


function toGameOption(game) {
  const imageId = game?.cover?.image_id;
  return {
    id: game.id,
    name: game.name,
    label: game.name + (game.first_release_date ? ` (${new Date(game.first_release_date * 1000).getFullYear()})` : ""),
    image: imageId ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${imageId}.jpg` : null,
  };
}

function GameSearch({ value = null, autoFocus = false, onChange, onBlur }) {
  const [input, setInput] = useState("");
  const [options, setOptions] = useState([]);

  useEffect(() => {
    if (input.trim().length < 3 || typeof window.clipx?.searchGames !== "function") {
      setOptions([]);
      return undefined;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      const games = await window.clipx.searchGames(input.trim()).catch(() => []);
      if (!cancelled) {
        setOptions((games || []).map(toGameOption));
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [input]);

  return (
    <Autocomplete
      className="detected-game-search"
      size="small"
      options={options}
      value={value}
      filterOptions={(gameList) => gameList}
      isOptionEqualToValue={(option, selected) => option.id === selected.id}
      onInputChange={(_event, nextInput) => setInput(nextInput)}
      onChange={(_event, game) => onChange(game)}
      onBlur={onBlur}
      renderInput={(params) => <TextField {...params} autoFocus={autoFocus} label="Search games" />}
    />
  );
}

function GameAssignmentsDialog({ excluded = false, onClose }) {
  const [allAssignments, setAssignments] = useState([]);
  const [runningApps, setRunningApps] = useState(null);
  const [draft, setDraft] = useState(null);
  const [opener] = useState(() => document.activeElement);
  const addButtonRef = useRef(null);
  const backdropProps = useBackdropClose(onClose, true);
  const assignments = allAssignments.filter((assignment) => assignment.excluded === excluded);
  const rowClass = `game-assignments-row${excluded ? " game-assignments-row--excluded" : ""}`;

  useEffect(() => {
    const root = document.getElementById("root");
    root.inert = true;
    addButtonRef.current?.focus();
    return () => {
      root.inert = false;
      opener?.focus?.();
    };
  }, [opener]);

  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    window.clipx?.listGameAssignments?.()
      .then(setAssignments)
      .catch((err) => console.error("Failed to load game assignments:", err));
  }, []);

  function loadRunningApps() {
    window.clipx?.listRunningApps?.()
      .then(setRunningApps)
      .catch((err) => {
        console.error("Failed to list running apps:", err);
        setRunningApps([]);
      });
  }

  function startDraft() {
    setDraft({ game: null, exe: "" });
    loadRunningApps();
  }

  async function updateDraft(change) {
    const next = { ...draft, ...change };
    setDraft(next);
    if (!next.exe || (!excluded && !next.game?.id)) {
      return;
    }

    const saving = excluded
      ? window.clipx.excludeGame(next.exe)
      : window.clipx.assignGame(next.exe, { id: next.game.id, name: next.game.name, image: next.game.image });
    const updated = await saving.catch((err) => {
      console.error(excluded ? "Failed to exclude the app:" : "Failed to assign the game:", err);
      return null;
    });
    if (updated) {
      setAssignments(updated);
      setDraft((current) => (current === next ? null : current));
    }
  }

  async function removeAssignment(exe) {
    const updated = await window.clipx.removeGameAssignment(exe).catch((err) => {
      console.error("Failed to remove the game assignment:", err);
      return null;
    });
    if (updated) {
      setAssignments(updated);
    }
  }

  return createPortal(
    <div className="delete-modal" {...backdropProps}>
      <div className="delete-modal-content game-assignments-modal" role="dialog" aria-modal="true" aria-labelledby="game-assignments-title">
        <h3 id="game-assignments-title">{excluded ? "Excluded apps" : "Assigned games"}</h3>
        <div className={`${rowClass} game-assignments-head`}>
          <span>#</span>
          {!excluded && <span>Game</span>}
          <span>Process</span>
        </div>
        <div className="game-assignments-list">
          {assignments.map((assignment, index) => (
            <div className={rowClass} key={assignment.exe}>
              <span>{index + 1}</span>
              {!excluded && <span className="game-assignments-cell" title={assignment.game?.name}>{assignment.game?.name}</span>}
              <span className="app-option game-assignments-process" title={assignment.exe}>
                <TrackIcon kind="app" exe={assignment.exe} />
                <span className="game-assignments-cell">{assignment.exe}</span>
              </span>
              <IconButton size="small" aria-label={`Remove ${assignment.exe}`} onClick={() => removeAssignment(assignment.exe)}>
                <CloseIcon fontSize="small" />
              </IconButton>
            </div>
          ))}
          {draft && (
            <div className={rowClass}>
              <span>{assignments.length + 1}</span>
              {!excluded && <GameSearch autoFocus value={draft.game} onChange={(game) => updateDraft({ game })} />}
              <FormControl size="small" fullWidth>
                <InputLabel id="assign-app-label">Running app</InputLabel>
                <Select
                  autoFocus={excluded}
                  labelId="assign-app-label"
                  label="Running app"
                  value={draft.exe}
                  onOpen={loadRunningApps}
                  onChange={(event) => updateDraft({ exe: event.target.value })}
                >
                  {runningApps === null && <MenuItem disabled value="">Loading...</MenuItem>}
                  {(runningApps || []).map((runningApp) => (
                    <MenuItem key={runningApp.exe} value={runningApp.exe}>
                      <span className="app-option"><TrackIcon kind="app" exe={runningApp.exe} />{runningApp.exe} · {runningApp.title}</span>
                    </MenuItem>
                  ))}
                  {draft.exe && !runningApps?.some((runningApp) => runningApp.exe === draft.exe) && (
                    <MenuItem value={draft.exe}>
                      <span className="app-option"><TrackIcon kind="app" exe={draft.exe} />{draft.exe}</span>
                    </MenuItem>
                  )}
                </Select>
              </FormControl>
              <IconButton size="small" aria-label="Cancel" onClick={() => setDraft(null)}>
                <CloseIcon fontSize="small" />
              </IconButton>
            </div>
          )}
          {!assignments.length && !draft && (
            <p className="card-copy game-assignments-empty">
              {excluded
                ? "No apps excluded. Add one that ClipX keeps mistaking for a game."
                : "No games assigned. Add one for a game that's running under an app ClipX doesn't recognize."}
            </p>
          )}
        </div>
        <div className="game-assignments-actions">
          <button className="cancel-button" onClick={onClose}>Close</button>
          <button className="rename-button" ref={addButtonRef} disabled={Boolean(draft)} onClick={startDraft}>Add new</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function NumberField({ value, clamp, min, max, onCommit, ...props }) {
  const [draft, setDraft] = useState(null);

  function commit(nextValue) {
    setDraft(null);
    if (String(nextValue).trim() === "") {
      return;
    }

    const clamped = clamp(nextValue);
    if (clamped !== value) {
      onCommit(clamped);
    }
  }

  return (
    <TextField
      size="small"
      type="number"
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => commit(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.target.blur();
        }
      }}
      slotProps={{ htmlInput: { min, max, step: 1 } }}
      {...props}
    />
  );
}

function BitrateField({ value, onCommit }) {
  return (
    <NumberField
      label={`Bitrate (${MIN_BITRATE_MBPS}-${MAX_BITRATE_MBPS} Mbps)`}
      value={value}
      clamp={(nextValue) => clampBitrate(nextValue, value)}
      min={MIN_BITRATE_MBPS}
      max={MAX_BITRATE_MBPS}
      onCommit={onCommit}
      sx={{ width: 190 }}
    />
  );
}

function VolumeRow({ label, value, disabled = false, onCommit }) {
  const [volume, setVolume] = useState(value);

  return (
    <div className="quality-row">
      <span>{label}</span>
      <Slider
        className="volume-slider"
        size="small"
        aria-label={label}
        disabled={disabled}
        min={0}
        max={MAX_RECORD_VOLUME}
        step={5}
        value={volume}
        onChange={(_event, nextVolume) => setVolume(nextVolume)}
        onChangeCommitted={(_event, nextVolume) => onCommit(nextVolume)}
      />
      <span className="volume-value">{volume}%</span>
    </div>
  );
}

function ScreenMap({ screens, getRole, isOn, canPickPrimary, onToggle, onPick }) {
  const minX = Math.min(...screens.map((screen) => screen.x));
  const minY = Math.min(...screens.map((screen) => screen.y));
  const totalWidth = Math.max(...screens.map((screen) => screen.x + screen.width)) - minX;
  const totalHeight = Math.max(...screens.map((screen) => screen.y + screen.height)) - minY;
  const scale = MAP_SCREEN_HEIGHT / Math.max(...screens.map((screen) => screen.height));

  return (
    <div
      className="screen-map"
      style={{ aspectRatio: `${totalWidth} / ${totalHeight}`, maxWidth: `${totalWidth * scale}px` }}
    >
      {screens.map((screen) => {
        const role = getRole(screen);
        const pickable = canPickPrimary && role !== "Off";
        return (
          <div
            key={screen.id}
            className="screen-slot"
            style={{
              left: `${((screen.x - minX) / totalWidth) * 100}%`,
              top: `${((screen.y - minY) / totalHeight) * 100}%`,
              width: `${(screen.width / totalWidth) * 100}%`,
              height: `${(screen.height / totalHeight) * 100}%`,
            }}
          >
            <div
              className={`screen-tile screen-tile--${role === "Off" ? "off" : role.startsWith("Primary") ? "primary" : "secondary"} ${pickable ? "screen-tile--pickable" : ""}`}
              role={pickable ? "button" : undefined}
              tabIndex={pickable ? 0 : undefined}
              title={`${screen.label || `Screen ${screen.number}`} · ${screen.width} × ${screen.height}`}
              onClick={() => pickable && onPick(screen)}
              onKeyDown={(event) => {
                if (pickable && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  onPick(screen);
                }
              }}
            >
              <span className="screen-number">{screen.number}</span>
              <span className="screen-size">{screen.width} × {screen.height}</span>
              <span className="screen-role">{role}</span>
              <label className="screen-record" onClick={(event) => event.stopPropagation()}>
                <Checkbox
                  size="small"
                  checked={isOn(screen)}
                  onChange={(event) => onToggle(screen, event.target.checked)}
                />
                Record
              </label>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function Recording() {
  const [options, setOptions] = useState();
  const [capturingHotkey, setCapturingHotkey] = useState(false);
  const [changingGame, setChangingGame] = useState(false);
  const [showingAssignments, setShowingAssignments] = useState(false);
  const [showingExclusions, setShowingExclusions] = useState(false);
  const [microphones, setMicrophones] = useState(null);
  const loadedRef = useRef(false);
  const clippingState = useClippingState();
  const { session, loading: authLoading } = useAuthSession();

  const recording = getRecordingOptions(options);
  const screens = clippingState?.screens || [];
  const plan = planRecorders(screens, options);
  const enabledIds = new Set(getEnabledScreens(screens, recording.clipDisabledScreens).map((screen) => screen.id));
  const follows = plan[0]?.screenId === null;
  const isRecording = clippingState?.status === "ready";
  const multipleScreens = screens.length > 1;
  const detected = clippingState?.game || null;
  const gameName = detected?.game?.name || detected?.name;
  const chosenMic = recording.clipMicDevice;
  const connectedMic = findMicrophone(microphones || [], chosenMic);
  const recordingStatus = clippingState?.recordingStatus || null;
  const recordingActive = recordingStatus === "on" || recordingStatus === "paused";
  const recordTone = recordingActive ? "on" : recordingStatus ? "busy" : "off";

  function updateOption(key, value) {
    setOptions((previous) => ({ ...(previous || {}), [key]: value }));
  }

  function loadMicrophones() {
    window.clipx?.listMicrophones?.()
      .then(setMicrophones)
      .catch((err) => console.error("Failed to list microphones:", err));
  }

  useEffect(() => {
    loadMicrophones();
    const timer = setInterval(loadMicrophones, MICROPHONE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getOptions().then((loadedOptions) => {
      if (!cancelled) {
        setOptions(loadedOptions || {});
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!options) {
      return;
    }
    if (!loadedRef.current) {
      loadedRef.current = true;
      return;
    }

    window.clipx?.saveOptions?.(options).catch((err) => {
      console.error("Failed to save options:", err);
    });
  }, [options]);

  function runRecordingAction(action) {
    window.clipx?.[action]?.()?.catch((err) => console.error(`Failed to ${action}:`, err));
  }

  function getRole(screen) {
    const roams = follows && enabledIds.size === 1;
    if (!enabledIds.has(screen.id) && !roams) return "Off";
    if (!follows) return plan[0]?.screenId === screen.id ? "Primary" : "Secondary";
    if (!isRecording) return "Auto";
    if (clippingState.primaryScreenId === screen.id) return "Primary now";
    return roams ? "Auto" : "Secondary";
  }

  function toggleScreen(screen, enabled) {
    const disabled = recording.clipDisabledScreens.map(String).filter((id) => id !== String(screen.id));
    updateOption("clipDisabledScreens", enabled ? disabled : [...disabled, String(screen.id)]);
  }

  function handleHotkeyKeyDown(event) {
    if (!capturingHotkey) {
      return;
    }

    event.preventDefault();
    if (event.key === "Escape") {
      setCapturingHotkey(false);
      return;
    }

    const accelerator = toAccelerator(event);
    if (accelerator) {
      updateOption("clipHotkey", accelerator);
      setCapturingHotkey(false);
    }
  }

  async function pickGame(game) {
    if (!game?.id || typeof window.clipx?.setDetectedGame !== "function") {
      return;
    }
    await window.clipx.setDetectedGame({ id: game.id, name: game.name, image: game.image }).catch((err) => {
      console.error("Failed to set the detected game:", err);
    });
    setChangingGame(false);
  }

  function excludeDetected(exe) {
    window.clipx?.excludeGame?.(exe).catch((err) => console.error("Failed to exclude the app:", err));
  }

  if (!options) {
    return (
      <div className="settings-container settings-page">
        <div className="state-loader"><CircularProgress /></div>
      </div>
    );
  }

  return (
    <div className="settings-container settings-page recording-page">
      <div className="settings-hero">
        <div>
          <p className="eyebrow">Capture</p>
          <h2>Recording</h2>
          <span className={`recording-status recording-status--${STATUS_TONES[clippingState?.status] || "off"}`} role="status">
            {(clippingState?.status === "installing" || clippingState?.status === "starting") && <CircularProgress size={12} color="inherit" />}
            {getClippingStatusLabel(clippingState)}
          </span>
        </div>
        <div className="recording-hero-controls">
          <div className="record-controls">
            <Button
              className={`record-button record-button--${recordTone}`}
              variant={recordingActive ? "outlined" : "text"}
              color={recordingActive ? "success" : "inherit"}
              disabled={Boolean(recordingStatus) && !recordingActive}
              startIcon={<span className="record-dot" />}
              onClick={() => runRecordingAction(recordingStatus ? "stopRecording" : "startRecording")}
            >
              {RECORD_BUTTON_LABELS[recordingStatus] || "Start Recording"}
            </Button>
            {recordingActive && (
              <IconButton
                aria-label={recordingStatus === "paused" ? "Resume Recording" : "Pause Recording"}
                title={recordingStatus === "paused" ? "Resume Recording" : "Pause Recording"}
                onClick={() => runRecordingAction(recordingStatus === "paused" ? "resumeRecording" : "pauseRecording")}
              >
                {recordingStatus === "paused" ? <PlayArrowIcon /> : <PauseIcon />}
              </IconButton>
            )}
          </div>
          <FormControlLabel
            control={
              <Checkbox
                checked={Boolean(options.clippingEnabled)}
                disabled={!options.clipsFolder}
                onChange={(event) => updateOption("clippingEnabled", event.target.checked)}
              />
            }
            label="Clipping on"
          />
          <Button
            variant="outlined"
            data-disable-global-hotkeys
            onClick={() => setCapturingHotkey(true)}
            onKeyDown={handleHotkeyKeyDown}
            onBlur={() => setCapturingHotkey(false)}
          >
            {capturingHotkey ? "Press a hotkey..." : `Hotkey: ${recording.clipHotkey}`}
          </Button>
          <NumberField
            label={`Clip length (${MIN_CLIP_SECONDS}-${MAX_CLIP_SECONDS}s)`}
            value={recording.clipSeconds}
            clamp={clampClipSeconds}
            min={MIN_CLIP_SECONDS}
            max={MAX_CLIP_SECONDS}
            onCommit={(seconds) => updateOption("clipSeconds", seconds)}
            sx={{ width: 180 }}
          />
        </div>
      </div>

      {!options.clipsFolder && (
        <p className="card-copy recording-warning">Choose a clips folder in Settings to turn on clipping.</p>
      )}
      {clippingState?.hotkeyError && (
        <p className="card-copy recording-warning">{clippingState.hotkeyError}</p>
      )}

      <div className="settings-grid">
        <section className="settings-card recording-card--wide">
          <div className="recording-card-header">
            <h4>Screens</h4>
            <Button size="small" startIcon={<VisibilityOutlinedIcon fontSize="small" />} onClick={() => window.clipx?.identifyScreens?.()}>
              Identify screens
            </Button>
          </div>
          {multipleScreens && (
            <div className="recording-row">
              <FormControlLabel
                control={
                  <Checkbox
                    checked={recording.clipAutoSwitch}
                    onChange={(event) => updateOption("clipAutoSwitch", event.target.checked)}
                  />
                }
                label="Switch primary screen automatically"
              />
              <FormControl size="small" disabled={!recording.clipAutoSwitch}>
                <Select value={recording.clipFollow} onChange={(event) => updateOption("clipFollow", event.target.value)}>
                  <MenuItem value="mouse">Follow your mouse</MenuItem>
                  <MenuItem value="focus">Follow the focused app</MenuItem>
                </Select>
              </FormControl>
            </div>
          )}
          {screens.length > 0 && (
            <ScreenMap
              screens={screens}
              getRole={getRole}
              isOn={(screen) => enabledIds.has(screen.id)}
              canPickPrimary={multipleScreens && !recording.clipAutoSwitch}
              onToggle={toggleScreen}
              onPick={(screen) => updateOption("clipPrimaryScreen", screen.id)}
            />
          )}
        </section>

        <section className="settings-card recording-card--wide">
          <h4>Quality</h4>
          <div className="quality-row">
            <span>{multipleScreens ? "Primary screen" : "Screen"}</span>
            <Select size="small" value={recording.clipPrimaryHeight} onChange={(event) => updateOption("clipPrimaryHeight", event.target.value)}>
              {QUALITY_HEIGHTS.map((height) => <MenuItem key={height} value={height}>{formatHeight(height)}</MenuItem>)}
            </Select>
            <Select size="small" value={recording.clipPrimaryFps} onChange={(event) => updateOption("clipPrimaryFps", event.target.value)}>
              {QUALITY_FPS.map((fps) => <MenuItem key={fps} value={fps}>{fps} fps</MenuItem>)}
            </Select>
            <BitrateField value={recording.clipPrimaryBitrate} onCommit={(mbps) => updateOption("clipPrimaryBitrate", mbps)} />
          </div>
          {multipleScreens && (
            <div className="quality-row">
              <span>Secondary screens</span>
              <Select size="small" value={recording.clipSecondaryHeight} onChange={(event) => updateOption("clipSecondaryHeight", event.target.value)}>
                {QUALITY_HEIGHTS.map((height) => <MenuItem key={height} value={height}>{formatHeight(height)}</MenuItem>)}
              </Select>
              <Select size="small" value={recording.clipSecondaryFps} onChange={(event) => updateOption("clipSecondaryFps", event.target.value)}>
                {QUALITY_FPS.map((fps) => <MenuItem key={fps} value={fps}>{fps} fps</MenuItem>)}
              </Select>
              <BitrateField value={recording.clipSecondaryBitrate} onCommit={(mbps) => updateOption("clipSecondaryBitrate", mbps)} />
            </div>
          )}
          <p className="card-copy">
            {plan.length
              ? `Estimated load: ${estimateLoad(plan)} · ${describeRecorders(plan)}`
              : "Turn on at least one screen to record."}
          </p>
        </section>

        <section className="settings-card recording-card--wide">
          <h4>Audio</h4>
          <div className="recording-row">
            <FormControlLabel
              control={<Checkbox checked={recording.clipMic} onChange={(event) => updateOption("clipMic", event.target.checked)} />}
              label="Record my microphone"
            />
            <FormControl size="small" disabled={!recording.clipMic}>
              <Select
                value={connectedMic?.id || chosenMic?.id || "default"}
                inputProps={{ "aria-label": "Microphone" }}
                onOpen={loadMicrophones}
                onChange={(event) => updateOption("clipMicDevice", microphones?.find((microphone) => microphone.id === event.target.value) || null)}
              >
                <MenuItem value="default">Default microphone</MenuItem>
                {(microphones || []).map((microphone) => (
                  <MenuItem key={microphone.id} value={microphone.id}>{microphone.name}</MenuItem>
                ))}
                {chosenMic && !connectedMic && (
                  <MenuItem value={chosenMic.id}>{chosenMic.name}{microphones && " (not connected, using default)"}</MenuItem>
                )}
              </Select>
            </FormControl>
          </div>
          <VolumeRow
            label="Microphone volume"
            value={recording.clipMicVolume}
            disabled={!recording.clipMic}
            onCommit={(volume) => updateOption("clipMicVolume", volume)}
          />
          <VolumeRow
            label="Desktop audio volume"
            value={recording.clipDesktopVolume}
            onCommit={(volume) => updateOption("clipDesktopVolume", volume)}
          />
          <div className="recording-row">
            <FormControlLabel
              control={<Checkbox checked={recording.clipAppTracks} onChange={(event) => updateOption("clipAppTracks", event.target.checked)} />}
              label="Separate audio tracks"
            />
          </div>
        </section>

        <section className="settings-card recording-card--wide">
          <div className="recording-card-header">
            <h4>Game detection</h4>
            <div>
              <Button size="small" disabled={!recording.clipDetectGame} onClick={() => setShowingAssignments(true)}>
                Assigned games
              </Button>
              <Button size="small" disabled={!recording.clipDetectGame} onClick={() => setShowingExclusions(true)}>
                Excluded apps
              </Button>
            </div>
          </div>
          <div className="recording-row">
            <FormControlLabel
              control={
                <Checkbox
                  checked={recording.clipDetectGame}
                  onChange={(event) => updateOption("clipDetectGame", event.target.checked)}
                />
              }
              label="Tag clips with the game you're playing"
            />
          </div>
          {recording.clipDetectGame && (
            detected ? (
              <div className="recording-row detected-game">
                {detected.game?.image && <img src={detected.game.image} alt="" className="detected-game-cover" />}
                <div>
                  <p className="audio-track-name">{detected.game?.name || detected.name}</p>
                  <p className="audio-track-detail">
                    {detected.exe} · {detected.game?.id
                      ? "matched on IGDB"
                      : session || authLoading
                        ? "not matched yet. Use Change to pick it."
                        : "not matched yet. Sign in to match it, or use Change to pick it."}
                  </p>
                </div>
                {!changingGame && (
                  <>
                    <Button size="small" onClick={() => setChangingGame(true)}>Change</Button>
                    <Button size="small" onClick={() => excludeDetected(detected.exe)}>Not a game</Button>
                  </>
                )}
                {changingGame && (
                  <GameSearch autoFocus onChange={pickGame} onBlur={() => setChangingGame(false)} />
                )}
              </div>
            ) : (
              <p className="card-copy">No game detected yet.</p>
            )
          )}
        </section>

        <section className="settings-card recording-card--wide">
          <div className="recording-card-header">
            <h4>Notifications</h4>
            <Button size="small" disabled={!recording.clipToastEnabled && !recording.clipSoundEnabled} onClick={() => window.clipx?.previewToast?.()}>Preview</Button>
          </div>
          <div className="recording-row">
            <FormControlLabel
              control={
                <Checkbox
                  checked={recording.clipToastEnabled}
                  onChange={(event) => updateOption("clipToastEnabled", event.target.checked)}
                />
              }
              label="Show a notification when a clip is saved"
            />
            <FormControl size="small" disabled={!recording.clipToastEnabled}>
              <Select value={recording.clipToastCorner} onChange={(event) => updateOption("clipToastCorner", event.target.value)}>
                <MenuItem value="right">Top right</MenuItem>
                <MenuItem value="left">Top left</MenuItem>
              </Select>
            </FormControl>
          </div>
          <div className="recording-row">
            <FormControlLabel
              control={
                <Checkbox
                  checked={recording.clipSoundEnabled}
                  onChange={(event) => updateOption("clipSoundEnabled", event.target.checked)}
                />
              }
              label="Play a sound"
            />
            <Slider
              size="small"
              aria-label="Notification sound volume"
              disabled={!recording.clipSoundEnabled}
              defaultValue={recording.clipSoundVolume}
              onChangeCommitted={(_event, value) => updateOption("clipSoundVolume", value)}
              sx={{ width: 180 }}
            />
          </div>
        </section>
      </div>

      <p className="card-copy recording-credit">Recording powered by OBS Studio (GPLv2).</p>
      {showingAssignments && <GameAssignmentsDialog onClose={() => setShowingAssignments(false)} />}
      {showingExclusions && <GameAssignmentsDialog excluded onClose={() => setShowingExclusions(false)} />}
    </div>
  );
}

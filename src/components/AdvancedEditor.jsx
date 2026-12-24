import { useEffect, useRef, useState } from "react";
import { Button, IconButton, Tab, Tabs, Tooltip } from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import RedoIcon from "@mui/icons-material/Redo";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import UndoIcon from "@mui/icons-material/Undo";

import AudioMixer from "./AudioMixer.jsx";
import { getEditableClipName, UploadMenu } from "./ClipEditor.jsx";
import ClipInfo from "./ClipInfo.jsx";
import EditorTimeline from "./EditorTimeline.jsx";
import ScreenStage from "./ScreenStage.jsx";
import VideoPlayer from "./VideoPlayer.jsx";
import { createEdit, hasEdits, useEditHistory } from "../lib/clipEdit.js";
import { useClipDraft } from "../lib/clipDraft.js";
import { useClipPlayback } from "../lib/clipPlayback.js";
import { isTextEntryActive } from "../lib/hotkeys.js";
import { usePlayerPrefs } from "../lib/playerPrefs.js";
import { closeGap, deleteSection, getSectionEnd, locateTime, moveSection, resolveSections, splitSection, trimSection } from "../lib/sections.js";
import { clamp } from "../lib/timeline.js";
import { toClipxUrl } from "../lib/trackMix.js";
import "./advancededitor.css";

const END_GAP = 0.01;
const DRAFT_STATUS_LABELS = { saved: "Draft saved", failed: "Couldn't save the draft" };

function Editor({ clip, draft, status, updateDraft, updateDetails, onClose, onSaveQueueEvent, onUploadQueueEvent, triggerClipIndexRefresh, authSession, uploading, saving }) {
  const playerRef = useRef(null);
  const [tab, setTab] = useState("publish");
  const [selected, setSelected] = useState(null);
  const { volume, muted, setVolume, setMuted } = usePlayerPrefs();
  const { details, ...savedEdit } = draft;
  const { history, edit, change, undo, redo } = useEditHistory(savedEdit);
  const playback = useClipPlayback(playerRef, clip, { sections: edit.sections, levels: edit.levels, volume, muted });
  const { group, mix, mixTracks, views, multiScreen, homePath, activePath, frontView, screen, currentTime, timelineDuration, seek } = playback;

  const inGap = selected === null && locateTime(playback.sections, currentTime).gap;
  let deleteTitle = "Split the clip to delete a part";
  if (edit.sections.length > 1) {
    deleteTitle = inGap ? "Close this gap (Delete)" : "Delete the highlighted part (Delete)";
  }

  function changeSections(update) {
    change((current) => ({ ...current, sections: update(current.sections) }));
  }

  function trim(index, edge, time) {
    changeSections((sections) => trimSection(sections, index, edge, time, timelineDuration));
  }

  function move(index, at) {
    changeSections((sections) => moveSection(sections, index, at));
  }

  function split() {
    const time = playback.getTime() ?? currentTime;
    setSelected(null);
    changeSections((sections) => splitSection(sections, time, timelineDuration));
  }

  function deleteCurrent() {
    const { sections } = playback;
    const time = playback.getTime() ?? currentTime;
    const { position, gap } = locateTime(sections, time);
    const closing = gap && selected === null;
    const target = closing ? null : sections.find(({ index }) => index === (selected ?? sections[position].index));
    const next = closing ? closeGap(edit.sections, time, timelineDuration) : deleteSection(edit.sections, target.index, timelineDuration);
    if (next === edit.sections) {
      return;
    }

    const parts = resolveSections(next, timelineDuration);
    const start = parts[0].at;
    changeSections(() => next);
    setSelected(null);
    seek(clamp(closing ? getSectionEnd(sections[position - 1]) : target.at, start, Math.max(start, getSectionEnd(parts[parts.length - 1]) - END_GAP)));
  }

  function step(target, apply) {
    if (target) {
      setSelected(null);
      playback.holdPosition(target.sections[0].screen);
      apply();
    }
  }

  function undoStep() {
    step(history.past[history.past.length - 1], undo);
  }

  function redoStep() {
    step(history.future[0], redo);
  }

  useEffect(() => updateDraft(() => edit), [edit]);

  useEffect(() => {
    function onKeyDown(e) {
      if (isTextEntryActive(e)) {
        return;
      }

      if (!e.ctrlKey) {
        if (e.code === "KeyS") {
          split();
        } else if (e.code === "Delete" || e.code === "Backspace") {
          deleteCurrent();
        }
        return;
      }

      if (e.code === "KeyY" || (e.code === "KeyZ" && e.shiftKey)) {
        e.preventDefault();
        redoStep();
      } else if (e.code === "KeyZ") {
        e.preventDefault();
        undoStep();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div className="advanced-editor">
      <header className="advanced-editor-header">
        <Button variant="outlined" size="small" startIcon={<ArrowBackIcon />} sx={{ flexShrink: 0 }} onClick={onClose}>
          Back
        </Button>
        <h2 className="advanced-editor-title" title={clip.name}>{getEditableClipName(clip.name) || "Untitled Clip"}</h2>
        <ClipInfo clip={clip} game={group?.manifest?.game} />
        <div className="advanced-editor-history">
          <span className="advanced-editor-draft" role="status">{DRAFT_STATUS_LABELS[status]}</span>
          <Tooltip title="Undo (Ctrl + Z)">
            <span>
              <IconButton aria-label="Undo" disabled={!history.past.length} onClick={undoStep}><UndoIcon /></IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Redo (Ctrl + Y)">
            <span>
              <IconButton aria-label="Redo" disabled={!history.future.length} onClick={redoStep}><RedoIcon /></IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Remove all edits">
            <span>
              <IconButton
                aria-label="Remove all edits"
                disabled={!hasEdits(edit)}
                onClick={() => step(createEdit(), () => change(() => createEdit()))}
              >
                <RestartAltIcon />
              </IconButton>
            </span>
          </Tooltip>
        </div>
      </header>

      <div className="advanced-editor-main">
        <div className="advanced-editor-stage">
          <ScreenStage
            views={views}
            frontPath={activePath}
            playerRef={playerRef}
            ratio={playback.videoRatio}
            onSelect={(path) => {
              playback.holdPosition(path);
              changeSections((sections) => sections.map((section) => ({ ...section, screen: path === homePath ? null : path })));
            }}
          >
            <VideoPlayer
              ref={playerRef}
              src={toClipxUrl(activePath)}
              crossOrigin="anonymous"
              poster={activePath === clip.path && clip.thumbnailPath ? `clipx://image?path=${encodeURIComponent(clip.thumbnailPath)}` : undefined}
              volume={volume}
              muted={muted}
              sections={playback.playerSections}
              onLoadedMetadata={playback.handleLoadedMetadata}
              onTimeUpdate={playback.handleTimeUpdate}
              onVolumeChange={({ volume: v, muted: m }) => {
                setVolume(v);
                setMuted(m);
              }}
              onKeyDown={(e) => playback.handleKeyDown(e, trim)}
            />
          </ScreenStage>
        </div>

        <aside className="advanced-editor-panel">
          {mixTracks.length > 0 && (
            <Tabs value={tab} onChange={(_event, value) => setTab(value)} variant="fullWidth">
              <Tab label="Audio" value="audio" />
              <Tab label="Publish" value="publish" />
            </Tabs>
          )}
          {tab === "audio" && mixTracks.length > 0 && (
            <AudioMixer
              alwaysOpen
              tracks={mixTracks}
              levels={edit.levels}
              game={group?.manifest?.game}
              onChange={(update) => change((current) => ({ ...current, levels: typeof update === "function" ? update(current.levels) : update }))}
            />
          )}
          <div hidden={tab !== "publish" && mixTracks.length > 0}>
            <UploadMenu
              clip={clip}
              group={group}
              mix={mix}
              screen={screen}
              target={multiScreen ? frontView : null}
              sections={playback.fileSections}
              timelineLoaded={playback.timelineLoaded}
              details={details}
              onDetailsChange={updateDetails}
              session={authSession}
              onSaveQueueEvent={onSaveQueueEvent}
              onUploadQueueEvent={onUploadQueueEvent}
              onRefreshIndex={triggerClipIndexRefresh}
              uploading={uploading}
              saving={saving}
            />
          </div>
        </aside>
      </div>

      <EditorTimeline
        duration={timelineDuration}
        currentTime={currentTime}
        getTime={playback.getTime}
        sections={playback.sections}
        selected={selected}
        onSeek={seek}
        onTrim={trim}
        onMove={move}
        onSelect={setSelected}
      >
        <Tooltip title="Split at the playhead (S)">
          <span>
            <IconButton size="small" aria-label="Split" disabled={splitSection(edit.sections, currentTime, timelineDuration) === edit.sections} onClick={split}>
              <ContentCutIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={deleteTitle}>
          <span>
            <IconButton size="small" aria-label={inGap ? "Close gap" : "Delete part"} disabled={edit.sections.length < 2} onClick={deleteCurrent}>
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </EditorTimeline>
    </div>
  );
}

export default function AdvancedEditor(props) {
  const store = useClipDraft(props.clip.path);
  return store.loaded ? <Editor {...props} {...store} /> : <div className="advanced-editor" />;
}

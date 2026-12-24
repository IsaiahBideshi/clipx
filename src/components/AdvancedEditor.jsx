import { useEffect, useRef, useState } from "react";
import { Button, IconButton, Tab, Tabs, Tooltip } from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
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
import { toClipxUrl } from "../lib/trackMix.js";
import "./advancededitor.css";

const DRAFT_STATUS_LABELS = { saved: "Draft saved", failed: "Couldn't save the draft" };

function Editor({ clip, draft, status, updateDraft, updateDetails, onClose, onSaveQueueEvent, onUploadQueueEvent, triggerClipIndexRefresh, authSession, uploading, saving }) {
  const playerRef = useRef(null);
  const [tab, setTab] = useState("publish");
  const { volume, muted, setVolume, setMuted } = usePlayerPrefs();
  const { details, ...savedEdit } = draft;
  const { history, edit, change, undo, redo } = useEditHistory(savedEdit);
  const [section] = edit.sections;

  const playback = useClipPlayback(playerRef, clip, { screenPath: section.screen, levels: edit.levels, volume, muted });
  const { group, mix, mixTracks, views, multiScreen, homePath, activePath, frontView, offset, screen, currentTime, timelineDuration, seek } = playback;
  const inPoint = section.start;
  const outPoint = section.end === null ? timelineDuration : Math.min(section.end, timelineDuration);

  function changeSection(patch) {
    change((current) => ({ ...current, sections: [{ ...current.sections[0], ...patch }] }));
  }

  function setStart(start) {
    changeSection({ start });
  }

  function setEnd(end) {
    changeSection({ end: end >= timelineDuration ? null : end });
  }

  function step(target, apply) {
    if (target) {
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
      if (!e.ctrlKey || isTextEntryActive(e)) {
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
              changeSection({ screen: path === homePath ? null : path });
            }}
          >
            <VideoPlayer
              ref={playerRef}
              src={toClipxUrl(activePath)}
              crossOrigin="anonymous"
              poster={activePath === clip.path && clip.thumbnailPath ? `clipx://image?path=${encodeURIComponent(clip.thumbnailPath)}` : undefined}
              volume={volume}
              muted={muted}
              startTime={inPoint - offset}
              endTime={section.end === null ? Infinity : section.end - offset}
              onLoadedMetadata={playback.handleLoadedMetadata}
              onTimeUpdate={playback.handleTimeUpdate}
              onVolumeChange={({ volume: v, muted: m }) => {
                setVolume(v);
                setMuted(m);
              }}
              onKeyDown={(e) => playback.handleKeyDown(e, { inPoint, outPoint, onSetIn: setStart, onSetOut: setEnd })}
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
              start={Math.max(0, inPoint - offset)}
              end={outPoint - offset}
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
        inPoint={inPoint}
        outPoint={outPoint}
        onSeek={seek}
        onSetIn={setStart}
        onSetOut={setEnd}
      />
    </div>
  );
}

export default function AdvancedEditor(props) {
  const store = useClipDraft(props.clip.path);
  return store.loaded ? <Editor {...props} {...store} /> : <div className="advanced-editor" />;
}

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Button, IconButton, Tab, Tabs, Tooltip } from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import RedoIcon from "@mui/icons-material/Redo";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import UndoIcon from "@mui/icons-material/Undo";

import AudioMixer from "./AudioMixer.jsx";
import { getEditableClipName, UploadMenu } from "./ClipEditor.jsx";
import ClipInfo from "./ClipInfo.jsx";
import ClipPicker from "./ClipPicker.jsx";
import EditorTimeline from "./EditorTimeline.jsx";
import EffectOptions from "./EffectOptions.jsx";
import ImageOptions from "./ImageOptions.jsx";
import PartOptions from "./PartOptions.jsx";
import ScreenStage from "./ScreenStage.jsx";
import SoundOptions from "./SoundOptions.jsx";
import TextLayer from "./TextLayer.jsx";
import TextOptions from "./TextOptions.jsx";
import VideoPlayer from "./VideoPlayer.jsx";
import { createEdit, hasEdits, useEditHistory } from "../lib/clipEdit.js";
import { getCaptionClips, getSpokenWords, toCaptions, useCaptions } from "../lib/captions.js";
import { useClipDraft } from "../lib/clipDraft.js";
import { getFileTitle, isVideoFile, readClip, useClipPlayback } from "../lib/clipPlayback.js";
import { isTextEntryActive } from "../lib/hotkeys.js";
import { importImage } from "../lib/images.js";
import { usePlayerPrefs } from "../lib/playerPrefs.js";
import { addClips, changeSection, closeGap, deleteSection, getSectionEnd, locateTime, moveSection, resolveSections, setSectionSpeed, splitSection, trimSection } from "../lib/sections.js";
import { importSound, isSoundFile } from "../lib/sounds.js";
import { addSubtitles, addText, changeParts, changeText, deletePart, getVisibleTexts } from "../lib/texts.js";
import { clamp } from "../lib/timeline.js";
import { toClipxUrl } from "../lib/trackMix.js";
import "./advancededitor.css";

const END_GAP = 0.01;
const ITEM_TABS = { text: "text", subtitle: "text", image: "images", effect: "effects", sound: "audio", clip: "edit" };
const ITEM_NAMES = { text: "text", subtitle: "text", image: "image", effect: "effect", sound: "sound" };
const EDIT_TABS = ["edit", "audio", "publish"];
const DRAFT_STATUS_LABELS = { saved: "Draft saved", failed: "Couldn't save the draft" };

function Editor({ clip, draft, status, updateDraft, updateDetails, onClose, onSaveQueueEvent, onUploadQueueEvent, triggerClipIndexRefresh, authSession, uploading, saving }) {
  const playerRef = useRef(null);
  const [tab, setTab] = useState("edit");
  const [selected, setSelected] = useState(null);
  const [selectedText, setSelectedText] = useState(null);
  const [fileError, setFileError] = useState(null);
  const [picking, setPicking] = useState(false);
  const [dropping, setDropping] = useState(false);
  const textInputRef = useRef(null);
  const insertRef = useRef(null);
  const { volume, muted, setVolume, setMuted } = usePlayerPrefs();
  const { details, ...savedEdit } = draft;
  const { history, edit, change, undo, redo } = useEditHistory(savedEdit);
  const playback = useClipPlayback(playerRef, clip, { sections: edit.sections, texts: edit.texts, levels: edit.levels, vertical: edit.vertical, volume, muted });
  const { main, playheadPart, targetView, screen, currentTime, duration, seek } = playback;
  const { group, mix } = main;

  const queryClient = useQueryClient();
  const captions = useCaptions();
  const currentText = edit.texts[selectedText];
  const currentTab = currentText && ITEM_TABS[currentText.kind];
  const subtitles = edit.texts
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.kind === "subtitle")
    .sort((a, b) => a.item.at - b.item.at);
  const subtitlePosition = subtitles.findIndex(({ index }) => index === selectedText);
  const inGap = selected === null && playback.inGap;
  const currentPart = playback.sections.find(({ index }) => index === selected) ?? (inGap ? null : playheadPart);
  const shownSource = playback.getSource(currentPart ?? playheadPart);
  const levelTracks = [...shownSource.levelTracks, ...playback.soundTracks];
  let deleteTitle = "Split the clip to delete a part";
  if (currentText) {
    deleteTitle = `Delete the selected ${ITEM_NAMES[currentText.kind]} (Delete)`;
  } else if (edit.sections.length > 1) {
    deleteTitle = inGap ? "Close this gap (Delete)" : "Delete the highlighted part (Delete)";
  }

  function selectPart(index) {
    setSelected(index);
    setSelectedText(null);
    if (index !== null) {
      setTab((current) => (EDIT_TABS.includes(current) ? current : "edit"));
    }
  }

  function selectText(index, { kind } = edit.texts[index]) {
    setSelected(null);
    setSelectedText(index);
    setTab(ITEM_TABS[kind]);
  }

  function changeSections(next, from = edit) {
    const parts = changeParts(from, next, duration);
    change((current) => ({ ...current, ...parts }));
  }

  function trim(index, edge, time, from = edit) {
    const next = trimSection(from.sections, index, edge, time, duration);
    if (edge === "end") {
      applyKeepingPicture(next, () => changeSections(next, from));
    } else {
      changeSections(next, from);
    }
  }

  function move(index, at, from) {
    changeSections(moveSection(from.sections, index, at), from);
  }

  function updateText(index, patch, step) {
    change((current) => ({ ...current, texts: changeText(current.texts, index, patch) }), step);
  }

  function showText(item) {
    if (item.kind === "sound") {
      return;
    }

    const isShownAt = (time) => getVisibleTexts([item], time).length > 0;
    if (!isShownAt(playback.getFrameTime() ?? currentTime)) {
      const first = playback.getFrameTime(item.at);
      seek(isShownAt(first) ? first : playback.getFrameTime(first + playback.getFrameLength(first)));
    }
  }

  function changeCurrentText(patch, step) {
    showText(currentText);
    updateText(selectedText, patch, step);
  }

  function insert(kind, items = [{}], at = null) {
    const time = playback.getFrameTime() ?? currentTime;
    const { sections } = playback;
    const end = getSectionEnd(sections[sections.length - 1]);
    const texts = items.reduce((list, item) => addText(list, kind, at ?? time, sections[0].at, end, item), edit.texts);
    const added = texts[texts.length - 1];
    playerRef.current?.pause();
    flushSync(() => {
      change((current) => ({ ...current, texts }));
      selectText(texts.length - 1, added);
    });
    showText(added);
    textInputRef.current?.select();
  }

  function startCaptions() {
    const clips = getCaptionClips(playback.sections, (part) => playback.getSource(part).voiceTrack);
    captions.start(clips, (results) => insertRef.current("captions", results));
  }

  function placeCaptions(clips) {
    const { sections } = playback;
    const words = getSpokenWords(clips, sections);
    const texts = addSubtitles(edit.texts, toCaptions(words, getSectionEnd(sections[sections.length - 1])));
    const count = texts.length - edit.texts.length;
    if (!count) {
      return words.length ? "Everything that's said already has a subtitle." : "Couldn't hear anyone talking in this clip.";
    }

    const first = edit.texts.length;
    flushSync(() => change((current) => ({ ...current, texts })));
    if (tab === "text" && !currentText) {
      selectText(first, texts[first]);
      showText(texts[first]);
    }
    return `Added ${count} ${count === 1 ? "subtitle" : "subtitles"}. Check the words: slang and accents are often misheard.`;
  }

  function stepSubtitle(direction) {
    const next = subtitles[subtitlePosition + direction];
    if (next) {
      playerRef.current?.pause();
      flushSync(() => selectText(next.index));
      showText(next.item);
      textInputRef.current?.focus();
    }
  }

  function deleteSubtitles() {
    change((current) => ({ ...current, texts: current.texts.filter((item) => item.kind !== "subtitle") }));
    setSelectedText(null);
  }

  async function addFiles(files, at) {
    setDropping(false);
    if (!files.length) {
      return;
    }

    setPicking(false);
    setFileError(null);
    const sounds = files.filter(isSoundFile);
    const clips = files.filter((file) => isVideoFile(file) && !sounds.includes(file));
    await importFiles("image", files.filter((file) => !sounds.includes(file) && !clips.includes(file)), importImage, at);
    await importFiles("sound", sounds, importSound, at);
    await importFiles("clip", clips, (file) => readClip(window.clipx.getFilePath(file)), at);
  }

  async function importFiles(kind, files, importFile, at) {
    try {
      const items = [];
      for (const file of files) {
        items.push(await importFile(file));
      }
      if (items.length) {
        insertRef.current(kind, items, at);
      }
    } catch (error) {
      console.error(`Failed to add a file (${kind}):`, error);
      setFileError({ tab: ITEM_TABS[kind], message: error.message });
      setTab(ITEM_TABS[kind]);
    } finally {
      queryClient.invalidateQueries({ queryKey: ["sounds"] });
    }
  }

  function changePart(patch) {
    if (currentPart.index !== playheadPart.index || playback.inGap) {
      seek(currentPart.at);
    }
    changeSections(changeSection(edit.sections, currentPart.index, patch));
  }

  function applyKeepingPicture(next, apply) {
    const time = playback.getTime() ?? currentTime;
    const { position, gap, source } = locateTime(playback.sections, time);
    const { index } = playback.sections[position];
    const parts = resolveSections(next, duration);
    const part = parts.find((item) => item.index === index && item.start <= source && item.end >= source);
    const end = getSectionEnd(parts[parts.length - 1]) - END_GAP;
    flushSync(apply);
    if (part && !gap) {
      seek(part.at + (source - part.start) / part.speed);
    } else if (time > end) {
      seek(end);
    }
  }

  function changeSpeed(speed) {
    const next = setSectionSpeed(edit.sections, currentPart.index, speed, duration);
    applyKeepingPicture(next, () => changeSections(next));
  }

  function split() {
    const time = playback.getTime() ?? currentTime;
    selectPart(null);
    change((current) => ({ ...current, sections: splitSection(current.sections, time, duration) }));
  }

  function addMerged(files, at) {
    const added = files.map((file) => ({ ...file, path: file.path === clip.path ? null : file.path }));
    const next = addClips(edit.sections, added, duration, at);
    const first = edit.sections.length;
    setPicking(false);
    playerRef.current?.pause();
    flushSync(() => {
      changeSections(next);
      selectPart(first);
    });
    seek(next[first].moved);
  }

  function deleteCurrent() {
    if (currentText) {
      change((current) => ({ ...current, texts: current.texts.filter((_item, index) => index !== selectedText) }));
      setSelectedText(null);
      return;
    }

    const { sections } = playback;
    const time = playback.getTime() ?? currentTime;
    const { position, gap } = locateTime(sections, time);
    const closing = gap && selected === null;
    const target = closing ? null : sections.find(({ index }) => index === (selected ?? sections[position].index));
    const next = closing ? closeGap(edit.sections, time, duration) : deleteSection(edit.sections, target.index, duration);
    if (next === edit.sections) {
      return;
    }

    const parts = resolveSections(next, duration);
    const start = parts[0].at;
    const left = closing ? changeParts(edit, next, duration) : deletePart(edit, next, target.index, duration);
    change((current) => ({ ...current, ...left }));
    selectPart(null);
    seek(clamp(closing ? getSectionEnd(sections[position - 1]) : target.at, start, Math.max(start, getSectionEnd(parts[parts.length - 1]) - END_GAP)));
  }

  function step(target, apply) {
    if (target) {
      selectPart(null);
      applyKeepingPicture(target.sections, apply);
    }
  }

  function undoStep() {
    step(history.past[history.past.length - 1], undo);
  }

  function redoStep() {
    step(history.future[0], redo);
  }

  useEffect(() => {
    insertRef.current = (kind, items, at) => {
      if (kind === "captions") {
        return placeCaptions(items);
      }
      return kind === "clip" ? addMerged(items, at) : insert(kind, items, at);
    };
  });

  useEffect(() => updateDraft(() => edit), [edit]);

  useEffect(() => {
    function onPaste(e) {
      if (!isTextEntryActive(e)) {
        addFiles([...e.clipboardData.files]);
      }
    }

    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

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
    <div
      className="advanced-editor"
      onDragOver={(e) => {
        e.preventDefault();
        setDropping(e.dataTransfer.types.includes("Files"));
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          setDropping(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        addFiles([...e.dataTransfer.files]);
      }}
    >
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
            views={shownSource.views}
            multi={playback.hasScreens}
            frontPath={(currentPart ?? playheadPart).path}
            playerRef={playerRef}
            ratio={playback.videoRatio}
            vertical={edit.vertical}
            disabled={!currentPart}
            onSelect={(path) => changePart({ screen: path === shownSource.homePath ? null : path })}
          >
            <VideoPlayer
              ref={playerRef}
              src={toClipxUrl(clip.path)}
              crossOrigin="anonymous"
              poster={playback.playerSections[0].path === clip.path && clip.thumbnailPath ? `clipx://image?path=${encodeURIComponent(clip.thumbnailPath)}` : undefined}
              volume={volume}
              muted={muted}
              sections={playback.playerSections}
              onPartChange={playback.handlePartChange}
              onTimeUpdate={playback.handleTimeUpdate}
              onVolumeChange={({ volume: v, muted: m }) => {
                setVolume(v);
                setMuted(m);
              }}
              onKeyDown={(e) => playback.handleKeyDown(e, trim)}
            >
              {edit.texts.length > 0 && (
                <TextLayer
                  texts={edit.texts}
                  frame={playback.frame}
                  currentTime={currentTime}
                  getTime={playback.getFrameTime}
                  getPicture={playback.getPicture}
                  selected={selectedText}
                  onSelect={selectText}
                  onMove={updateText}
                  onEdit={() => textInputRef.current?.select()}
                />
              )}
            </VideoPlayer>
          </ScreenStage>
        </div>

        <aside className="advanced-editor-panel">
          <Tabs
            value={tab}
            onChange={(_event, value) => {
              setTab(value);
              setFileError(null);
            }}
            variant="fullWidth"
          >
            <Tab label="Edit" value="edit" />
            <Tab label="Text" value="text" />
            <Tab label="Images" value="images" />
            <Tab label="Effects" value="effects" />
            <Tab label="Audio" value="audio" />
            <Tab label="Publish" value="publish" />
          </Tabs>
          {tab === "edit" && fileError?.tab === "edit" && <p className="part-options-error" role="alert">{fileError.message}</p>}
          {tab === "edit" && (
            <PartOptions
              part={currentPart}
              split={edit.sections.length > 1}
              vertical={edit.vertical}
              onSpeed={changeSpeed}
              onMuted={(nextMuted) => changePart({ muted: nextMuted })}
              onCrop={(crop) => changePart({ crop })}
              onVertical={(vertical) => change((current) => ({ ...current, vertical }))}
            />
          )}
          {tab === "text" && (
            <TextOptions
              item={currentTab === "text" ? currentText : null}
              inputRef={textInputRef}
              captions={captions}
              canCaption={playback.timelineLoaded}
              position={subtitlePosition}
              count={subtitles.length}
              onAdd={insert}
              onCaptions={startCaptions}
              onStep={stepSubtitle}
              onChange={changeCurrentText}
              onDelete={deleteCurrent}
              onDeleteAll={deleteSubtitles}
            />
          )}
          {tab === "images" && (
            <ImageOptions
              item={currentTab === "images" ? currentText : null}
              error={fileError?.tab === "images" ? fileError.message : null}
              onFiles={addFiles}
              onAdd={({ src, name, ratio }) => insert("image", [{ src, name, ratio }])}
              onChange={changeCurrentText}
              onDelete={deleteCurrent}
            />
          )}
          {tab === "effects" && (
            <EffectOptions
              item={currentTab === "effects" ? currentText : null}
              onAdd={(effect) => insert("effect", [{ effect }])}
              onChange={changeCurrentText}
              onDelete={deleteCurrent}
            />
          )}
          {tab === "audio" && (
            <SoundOptions
              item={currentTab === "audio" ? currentText : null}
              error={fileError?.tab === "audio" ? fileError.message : null}
              volume={muted ? 0 : volume}
              onFiles={addFiles}
              onAdd={(sound) => insert("sound", [sound])}
              onChange={changeCurrentText}
              onDelete={deleteCurrent}
            >
              {levelTracks.length > 0 && (
                <>
                  <h5 className="volumes-heading">{playback.merged ? `Volumes for ${getFileTitle(shownSource.path)}` : "Volumes"}</h5>
                  <AudioMixer
                    alwaysOpen
                    tracks={levelTracks}
                    levels={edit.levels}
                    game={shownSource.group?.manifest?.game}
                    onChange={(update) => change((current) => ({ ...current, levels: typeof update === "function" ? update(current.levels) : update }))}
                  />
                </>
              )}
            </SoundOptions>
          )}
          <div hidden={tab !== "publish"}>
            <UploadMenu
              clip={clip}
              group={group}
              mix={mix}
              screen={screen}
              target={main.multiScreen ? targetView : null}
              mixedScreens={playback.mixedScreens}
              vertical={edit.vertical}
              texts={edit.texts}
              levels={edit.levels}
              frame={playback.frame}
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
        duration={duration}
        currentTime={currentTime}
        getTime={playback.getTime}
        getFrameTime={playback.getFrameTime}
        getFrameLength={playback.getFrameLength}
        sections={playback.sections}
        edit={edit}
        texts={edit.texts}
        sounds={playback.sounds}
        selected={selected}
        selectedText={selectedText}
        onSeek={seek}
        onTrim={trim}
        onMove={move}
        onSelect={selectPart}
        onSelectText={selectText}
        onTextChange={updateText}
        onDropFiles={addFiles}
      >
        <Button size="small" startIcon={<AddIcon />} sx={{ textTransform: "none" }} onClick={() => setPicking(true)}>Add clip</Button>
        <Tooltip title="Split at the playhead (S)">
          <span>
            <IconButton size="small" aria-label="Split" disabled={splitSection(edit.sections, currentTime, duration) === edit.sections} onClick={split}>
              <ContentCutIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={deleteTitle}>
          <span>
            <IconButton size="small" aria-label={currentText ? `Delete ${ITEM_NAMES[currentText.kind]}` : inGap ? "Close gap" : "Delete part"} disabled={!currentText && edit.sections.length < 2} onClick={deleteCurrent}>
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </EditorTimeline>

      {dropping && <div className="advanced-editor-drop"><span>Drop clips, sounds or pictures to add them</span></div>}
      {picking && <ClipPicker added={playback.sections.map((part) => part.sourcePath)} onAdd={addMerged} onClose={() => setPicking(false)} />}
    </div>
  );
}

export default function AdvancedEditor(props) {
  const store = useClipDraft(props.clip.path, props.clip.renamedFrom);
  return store.loaded ? <Editor {...props} {...store} /> : <div className="advanced-editor" />;
}

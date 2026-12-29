import { useMemo, useRef, useState, useEffect } from "react";

import EditorTimeline from "./EditorTimeline.jsx";
import VideoPlayer from "./VideoPlayer";
import ClipDetailsFields from "./ClipDetailsFields.jsx";
import AudioMixer from "./AudioMixer.jsx";
import TextLayer from "./TextLayer.jsx";
import ClipInfo from "./ClipInfo.jsx";
import { useAskOnce } from "./AskOnceDialog.jsx";
import ScreenStage, { ScreenIcon } from "./ScreenStage.jsx";
import { toClipxUrl } from "../lib/trackMix.js";
import { useClipDraft } from "../lib/clipDraft.js";
import { createEdit, hasEdits } from "../lib/clipEdit.js";
import { useClipPlayback } from "../lib/clipPlayback.js";
import { changeSection, trimSection } from "../lib/sections.js";
import { getSavedEffects } from "../lib/effects.js";
import { getSavedSounds } from "../lib/sounds.js";
import { changeParts, drawLayers, getShownTexts } from "../lib/texts.js";
import { needsEncoding } from "../../electron/utils/clipSections.js";
import Button from '@mui/material/Button';
import { supabase, getSession } from "../lib/supabase.js";
import { getClipTagsError, getClipShareUrl, deleteClip } from "../lib/clipsApi.js";
import { getIpcErrorMessage } from "../lib/ipcErrors.js";
import { Divider, Menu, MenuItem, Tooltip, Typography } from '@mui/material';
import ContentCutIcon from "@mui/icons-material/ContentCut";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import CloseIcon from '@mui/icons-material/Close';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import BookmarkIcon from "@mui/icons-material/Bookmark";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import DeleteSweepIcon from "@mui/icons-material/DeleteSweep";
import CenterFocusStrongIcon from "@mui/icons-material/CenterFocusStrong";
import HistoryIcon from "@mui/icons-material/History";
import MovieEditIcon from "@mui/icons-material/MovieEdit";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import VideoLibraryIcon from "@mui/icons-material/VideoLibrary";
import fallBackThumb from "../assets/thumbnail.svg";
import { usePlayerPrefs } from "../lib/playerPrefs.js";
import { usePanelOpen } from "../lib/panelOpen.js";
import { useBackdropClose } from "../lib/modalClose.js";


export function getEditableClipName(fileName) {
  const name = String(fileName || "");
  return name.replace(/\.(mp4|webm|mov)$/i, "");
}

function getClipNameValidationError(value) {
  const name = String(value || "").trim();
  if (!name) {
    return "Enter a clip name.";
  }

  const baseName = getEditableClipName(name).trim();
  if (
    !baseName ||
    baseName === "." ||
    baseName === ".." ||
    /[<>:"/\\|?*\x00-\x1F]/.test(baseName) ||
    /[. ]$/.test(baseName) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(baseName)
  ) {
    return "Clip names cannot contain \\ / : * ? \" < > | or end with a space or period.";
  }

  return "";
}


export default function ClipEditor({
  clip, 
  onNextClip,
  onPrevClip,
  onSaveQueueEvent, 
  onUploadQueueEvent, 
  onDelete, 
  onClose, 
  baseFolder,
  triggerClipIndexRefresh,
  onViewLinked,
  onGoToUpload,
  onRename,
  onOpenEditor,
  authSession,
  uploading,
  saving
}) {
  const playerRef = useRef(null);
  const backdropProps = useBackdropClose(onClose, true);

  const [thumbSrc, setThumbSrc] = useState(fallBackThumb);

  const { volume, muted: isMuted, setVolume, setMuted: setIsMuted } = usePlayerPrefs();

  const [linkedClip, setLinkedClip] = useState(null);
  const [uploadId, setUploadId] = useState(clip.uploadId);
  const isSavedClip = clip.collection === "saved";

  const [timelineOpen, toggleTimeline] = usePanelOpen("timeline");
  const [isEdittingClipName, setIsEdittingClipName] = useState(false);
  const [clipName, setClipName] = useState(null);
  const [clipNameError, setClipNameError] = useState("");

  const { draft, updateDraft, updateDetails } = useClipDraft(isSavedClip ? null : clip.path, clip.renamedFrom);
  const playback = useClipPlayback(playerRef, clip, { sections: draft.sections, texts: draft.texts, levels: draft.levels, vertical: draft.vertical, volume, muted: isMuted });
  const { main, playheadPart, targetView, screen, currentTime, duration, timelineLoaded, seek } = playback;
  const { group, mix, multiScreen } = main;
  const levelTracks = [...main.levelTracks, ...playback.soundTracks];
  const shownSource = playback.getSource(playheadPart);

  const isTrimmed = draft.sections.length > 1 || draft.sections[0].start > 0 || draft.sections[0].end !== null;

  function trim(index, edge, time, from = draft) {
    updateDraft(() => changeParts(from, trimSection(from.sections, index, edge, time, duration), duration));
  }

  function selectView(nextPath) {
    const nextScreen = nextPath === shownSource.homePath ? null : nextPath;
    updateDraft(({ sections }) => ({ sections: changeSection(sections, playheadPart.index, { screen: nextScreen }) }));
  }

  function removeEdits() {
    updateDraft(() => createEdit());
  }

  useEffect(() => {
    if (clip?.name) {
      setClipName(getEditableClipName(clip.name));
      setClipNameError("");
    }
  }, [clip]);

  useEffect(() => {
    let mounted = true;

    function getThumbUrl(thumbPath) {
      return thumbPath ? `clipx://image?path=${encodeURIComponent(thumbPath)}` : null;
    }

    const cachedThumbUrl = getThumbUrl(clip.thumbnailPath);
    if (cachedThumbUrl) {
      setThumbSrc(cachedThumbUrl);
      return () => {
        mounted = false;
      };
    }

    setThumbSrc(fallBackThumb);

    const getThumbnail = window.clipx?.getThumbnail;
    if (typeof getThumbnail !== "function") {
      return () => {
        mounted = false;
      };
    }

    getThumbnail(clip.path, baseFolder)
      .then((thumbPath) => {
        if (mounted) {
          setThumbSrc(getThumbUrl(thumbPath));
        }
      })
      .catch((error) => {
        console.error("Failed to load thumbnail:", error);
      });

    return () => {
      mounted = false;
    };
  }, [clip, baseFolder]);

  function getLinkedClip() {
    const request = isSavedClip ? window.clipx?.getOriginalClip?.(clip.path) : window.clipx?.getSavedClip?.(clip.path);
    return Promise.resolve(request).catch((error) => {
      console.error(`Failed to load the ${isSavedClip ? "original" : "saved"} clip:`, error);
      return null;
    });
  }

  useEffect(() => {
    let cancelled = false;
    setLinkedClip(null);
    getLinkedClip().then((nextClip) => {
      if (!cancelled) {
        setLinkedClip(nextClip);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [clip.path, clip.collection]);

  useEffect(() => {
    if (isSavedClip || typeof window.clipx?.onLocalClipIndexChanged !== "function") {
      return undefined;
    }

    return window.clipx.onLocalClipIndexChanged((event) => {
      if (event?.type !== "removed" && event?.clip?.savedMetadata?.originalPath === clip.path) {
        setLinkedClip(event.clip);
      }
    });
  }, [isSavedClip, clip.path]);

  useEffect(() => {
    let cancelled = false;

    function loadUploadId() {
      window.clipx.getLocalClip(clip.path)
        .then((localClip) => {
          if (!cancelled) {
            setUploadId(localClip?.uploadId);
          }
        })
        .catch((error) => console.error("Failed to load the clip's upload:", error));
    }

    setUploadId(clip.uploadId);
    loadUploadId();
    const unsubscribe = window.clipx.onLocalClipIndexChanged((event) => {
      if (event?.clip?.path === clip.path || event?.clip?.savedMetadata?.originalPath === clip.path) {
        loadUploadId();
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [clip.path]);

  return (
    <div className="clip-editor-container" {...backdropProps}>
      
      <div className={"clip-editor"} tabIndex={-1}>
        <button className={"close-preview-btn"} onClick={onClose}>
          <CloseIcon fontSize={"large"} />
        </button>
        <ScreenStage
          views={shownSource.views}
          multi={playback.hasScreens}
          frontPath={playheadPart.path}
          playerRef={playerRef}
          ratio={playback.videoRatio}
          vertical={draft.vertical}
          disabled={playback.inGap}
          onSelect={selectView}
        >
          <VideoPlayer
            ref={playerRef}
            src={toClipxUrl(clip.path)}
            crossOrigin="anonymous"
            poster={playback.playerSections[0].path === clip.path ? thumbSrc : undefined}
            volume={volume}
            muted={isMuted}
            sections={playback.playerSections}
            showSkipButtons
            onNextClip={onNextClip}
            onPrevClip={onPrevClip}
            onPartChange={playback.handlePartChange}
            onTimeUpdate={playback.handleTimeUpdate}
            onVolumeChange={({ volume: v, muted: m }) => {
              setVolume(v);
              setIsMuted(m);
            }}
            onKeyDown={(e) => playback.handleKeyDown(e, trim)}
          >
            {draft.texts.length > 0 && (
              <TextLayer texts={draft.texts} frame={playback.frame} currentTime={currentTime} getTime={playback.getFrameTime} getPicture={playback.getPicture} />
            )}
          </VideoPlayer>
        </ScreenStage>

        <div className="clip-editor-title-row">
          <Typography
            variant="h5"
            sx={{
              flex: "1 1 240px",
              minWidth: 0,
              textAlign: "left",
              fontWeight: "bold",
            }}
            onClick={() => setIsEdittingClipName(true)}
          >
            {clipName || "Untitled Clip"}
          </Typography>
          <div className="video-title-actions">
            {!isSavedClip && hasEdits(draft) && (
              <Tooltip title="Remove all edits">
                <button type="button" className="video-action-button" aria-label="Remove all edits" onClick={removeEdits}>
                  <RestartAltIcon />
                </button>
              </Tooltip>
            )}
            {!isSavedClip && (
              <Button
                variant="outlined"
                size="small"
                startIcon={<MovieEditIcon />}
                sx={{ flexShrink: 0 }}
                onClick={onOpenEditor}
              >
                Open Editor
              </Button>
            )}
            {linkedClip && (
              <Button
                variant="outlined"
                size="small"
                startIcon={isSavedClip ? <HistoryIcon /> : <BookmarkIcon />}
                sx={{ flexShrink: 0 }}
                onClick={async () => {
                  const nextClip = await getLinkedClip();
                  nextClip ? onViewLinked(nextClip) : setLinkedClip(null);
                }}
              >
                {isSavedClip ? "View original" : "View saved"}
              </Button>
            )}
            {uploadId && (
              <Button
                variant="outlined"
                size="small"
                startIcon={<VideoLibraryIcon />}
                sx={{ flexShrink: 0 }}
                onClick={() => onGoToUpload(uploadId)}
              >
                Go to upload
              </Button>
            )}
            {isSavedClip && (
              <>
                <Tooltip title="Rename clip">
                  <button type="button" className="video-action-button" aria-label="Rename clip" onClick={() => onRename(clip)}>
                    <EditIcon />
                  </button>
                </Tooltip>
                <Tooltip title="Delete clip">
                  <button type="button" className="video-action-button danger" aria-label="Delete clip" onClick={() => onDelete(clip)}>
                    <DeleteIcon />
                  </button>
                </Tooltip>
              </>
            )}
          </div>
        </div>


        <ClipInfo clip={clip} game={group?.manifest?.game} />

        {!isSavedClip && (
          <div className="audio-mixer">
            <button
              type="button"
              className="audio-mixer-toggle"
              onClick={toggleTimeline}
              onPointerUp={() => document.activeElement?.blur()}
              aria-expanded={timelineOpen}
            >
              <ContentCutIcon fontSize="small" />
              <span>Timeline</span>
              {isTrimmed && <span className="audio-mixer-badge">Trimmed</span>}
              <ExpandMoreIcon fontSize="small" className={`audio-mixer-chevron ${timelineOpen ? "audio-mixer-chevron--open" : ""}`} />
            </button>
            {timelineOpen && (
              <EditorTimeline
                key={clip.path}
                duration={duration}
                currentTime={currentTime}
                getTime={playback.getTime}
                sections={playback.sections}
                edit={draft}
                onSeek={seek}
                onTrim={trim}
              />
            )}
          </div>
        )}

        {!isSavedClip && levelTracks.length > 0 && (
          <AudioMixer
            tracks={levelTracks}
            levels={draft.levels}
            game={group?.manifest?.game}
            onChange={(update) => updateDraft(({ levels }) => ({ levels: typeof update === "function" ? update(levels) : update }))}
          />
        )}
      </div>

      {!isSavedClip && (
        <div className="upload-container">
          <UploadMenu
            clip={clip}
            group={group}
            mix={mix}
            screen={screen}
            target={multiScreen ? targetView : null}
            mixedScreens={playback.mixedScreens}
            vertical={draft.vertical}
            texts={draft.texts}
            levels={draft.levels}
            frame={playback.frame}
            sections={playback.fileSections}
            timelineLoaded={timelineLoaded}
            details={draft.details}
            onDetailsChange={updateDetails}
            session={authSession}
            onSaveQueueEvent={onSaveQueueEvent}
            onUploadQueueEvent={onUploadQueueEvent}
            screens={multiScreen ? main.views : null}
            onDelete={(view, keep) => onDelete(clip, view, keep)}
            onRefreshIndex={triggerClipIndexRefresh}
            uploading={uploading}
            saving={saving}
          />
        </div>
      )}
    </div>
  );
}

export function UploadMenu({clip, group, mix, screen, screens, target, mixedScreens = false, vertical = false, texts = [], levels = {}, frame, sections, timelineLoaded, details, onDetailsChange, onRefreshIndex, onSaveQueueEvent, onUploadQueueEvent, onDelete, uploading, saving, session}) {
  const [deleteAnchor, setDeleteAnchor] = useState(null);
  const [friendsOptions, setFriendsOptions] = useState([]);
  const { ask, dialog } = useAskOnce();
  const userId = session?.user?.id;
  const emptyRange = timelineLoaded && !sections.length;
  const effects = getSavedEffects(texts, sections);
  const hasLayers = effects.length > 0 || getShownTexts(texts, sections).length > 0;

  useEffect(() => {
    async function loadFriends() {
      if (!userId) {
        setFriendsOptions([]);
        return;
      }

      const { data, error } = await supabase
        .from("friendships")
        .select("user_id, friend_id")
        .eq("status", "accepted")
        .or(`user_id.eq.${userId},friend_id.eq.${userId}`);

      if (error) {
        console.error("Failed to load friendships:", error);
        return;
      }

      let friendIds = data.map(f => (f.user_id === userId ? f.friend_id : f.user_id));

      if (friendIds.length === 0) {
        setFriendsOptions([]);
        return;
      }

      const { data: friendsData, error: friendsError } = await supabase
        .from("users")
        .select("id, username")
        .in("id", friendIds)

      if (friendsError) {
        console.error("Failed to load friend usernames:", friendsError);
        return;
      }

      if (!friendsData) {
        setFriendsOptions([]);
        return;
      }

      let friendsOptionsArr = [];
      for (const friendship of data) {
        const friendId = friendship.user_id === userId ? friendship.friend_id : friendship.user_id;
        const friendInfo = friendsData.find(f => f.id === friendId);
        if (friendInfo) {
          friendsOptionsArr.push({ id: friendId, label: friendInfo.username });
        }
      }
      setFriendsOptions(friendsOptionsArr);
    }

    loadFriends();
  }, [userId]);

  const detected = group?.manifest?.game;
  const detectedGame = useMemo(
    () => (detected?.id ? { id: detected.id, label: detected.label || detected.name, image: detected.image?.replace(/^https:/, "") || null } : null),
    [clip.path, detected?.id]
  );
  const { title: clipTitle, tags, visibility } = details;
  const game = details.game === undefined ? detectedGame : details.game;

  async function saveClip(title) {
    if (!window?.clipx?.saveClip) {
      console.error("window.clipx.saveClip is not available (preload not wired?)");
      return;
    }

    const saveId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const displayName = title?.trim() || getEditableClipName(clip?.name) || "Untitled Clip";
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      window.clipx.cancelSave?.(saveId);
    };
    onSaveQueueEvent?.({ type: "started", id: saveId, name: displayName, path: clip?.path, cancel });

    try {
      const layers = await drawLayers(texts, sections, frame);
      if (cancelled) return;
      const response = await window.clipx.saveClip({ id: saveId, clip, sections, vertical, layers, effects, sounds: getSavedSounds(texts, sections, levels), title, game, tags, mix });
      if (response?.status === 200) {
        onSaveQueueEvent?.({ type: "success", id: saveId, savedPath: response.path });
        return response;
      }
      onSaveQueueEvent?.({ type: "failed", id: saveId, error: response?.error || "Something went wrong saving this clip. Please try again." });
    } catch (err) {
      if (cancelled) return;
      console.error("Failed to save clip:", err);
      const message = getIpcErrorMessage(err);
      onSaveQueueEvent?.({ type: "failed", id: saveId, error: message || "Something went wrong saving this clip. Please try again." });
    }
  }

  async function saveClipRecord(clipData) {
    if (!userId) {
      return { data: null, error: new Error("No authenticated user found") };
    }

    return supabase.rpc('create_clip_with_tags', {
      title: clipData.title,
      visibility: clipData.visibility,
      game_id: clipData.game?.id ?? null,
      blob_name: clipData.blobName || "",
      thumbnail_blob_name: clipData.thumbnailBlobName || "",
      youtube_video_id: "",
      user_ids: clipData.tags.filter((tag) => tag?.id).map((tag) => tag.id),
      labels: clipData.tags.filter((tag) => typeof tag === "string").map((tag) => tag.trim()),
    });
  }

  async function uploadClip(title) {
    if (!window?.clipx?.uploadClip) {
      console.error("window.clipx.uploadClip is not available (preload not wired?)");
      return;
    }

    const saveCopy = await ask("saveCopyOnUpload", {
      message: "Also save a copy of this clip to your computer?",
      yesText: "Save a copy",
      noText: "Upload only",
    });
    if (saveCopy === null) return;

    const uploadId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const displayName = title?.trim() || getEditableClipName(clip?.name) || "Untitled Clip";
    let cancelled = false;
    let paused = null;
    let resumeUpload = () => {};
    const pause = () => {
      paused ??= new Promise((resolve) => {
        resumeUpload = resolve;
      });
    };
    const resume = () => {
      resumeUpload();
      paused = null;
    };
    const cancel = () => {
      cancelled = true;
      resume();
      window.clipx.cancelUpload?.(uploadId);
    };
    onUploadQueueEvent?.({ type: "started", id: uploadId, name: displayName, path: clip?.path, pause, resume, cancel });

    try {
      const tagsError = getClipTagsError(tags);
      if (tagsError) {
        onUploadQueueEvent?.({ type: "failed", id: uploadId, error: tagsError });
        return;
      }

      let source = { clip, sections, vertical, effects, mix };
      let layers = [];
      let sounds = [];
      if (saveCopy) {
        const saving = saveClip(displayName);
        const saved = needsEncoding(sections, vertical, hasLayers) ? await saving : null;
        if (cancelled) return;
        if (saved) {
          source = { clip: { ...clip, path: saved.path }, sections: [{ start: 0, end: saved.duration, at: 0 }], vertical: false, effects: [], mix: null };
        }
      }

      if (source.clip === clip) {
        layers = await drawLayers(texts, sections, frame);
        sounds = getSavedSounds(texts, sections, levels);
        if (cancelled) return;
      }

      const response = await window.clipx.uploadClip({ ...source, layers, sounds, id: uploadId, title: displayName, game, tags, userId });
      if (response?.status === 200) {
        await paused;
        if (cancelled) {
          await window.clipx.deleteClipBlob({ blobName: response.blobName, thumbnailBlobName: response.thumbnailBlobName })
            .catch((cleanupError) => console.error("Failed to delete a cancelled upload:", cleanupError));
          return;
        }

        const { data: clipId, error } = await saveClipRecord({
          id: uploadId,
          name: displayName,
          game: game,
          tags: tags,
          clip: clip,
          title: displayName,
          blobName: response.blobName,
          thumbnailBlobName: response.thumbnailBlobName,
          visibility: visibility,
          userId,
        });

        if (cancelled && clipId) {
          const deleted = await getSession()
            .then((currentSession) => deleteClip(currentSession, clipId))
            .catch((cleanupError) => ({ error: cleanupError }));
          if (deleted?.error) {
            console.error("Failed to delete a cancelled upload:", deleted.error);
            onUploadQueueEvent?.({
              type: "cancelFailed",
              id: uploadId,
              name: displayName,
              path: clip?.path,
              error: "Couldn't cancel, it was already uploaded. You can delete it from your Library.",
            });
          }
          return;
        }

        if (error) {
          console.error("Failed to save clip record to database:", error);
          try {
            await window.clipx.deleteClipBlob({
              blobName: response.blobName,
              thumbnailBlobName: response.thumbnailBlobName,
            });
          } catch (cleanupError) {
            console.error("Failed to clean up uploaded blobs after persistence failure:", cleanupError);
          }
          onUploadQueueEvent?.({ type: "failed", id: uploadId, error: `Upload succeeded but could not be saved to your library: ${error.message || "Please try again."}` });
          return;
        }

        window.clipx.addClipUpload(clip.path, clipId)
          .catch((uploadError) => console.error("Failed to mark the clip as uploaded:", uploadError));
        onUploadQueueEvent?.({
          type: "success",
          id: uploadId,
          clipId,
          shareUrl: visibility === "public" && clipId ? getClipShareUrl(clipId) : null,
        });
        return;
      }

      onUploadQueueEvent?.({ type: "failed", id: uploadId, error: response?.error || "Upload failed." });
    } catch (err) {
      if (cancelled) return;
      console.error("Failed to upload clip:", err);
      const message = getIpcErrorMessage(err);
      onUploadQueueEvent?.({ type: "failed", id: uploadId, error: message || "Upload failed." });
    }
  }

  return (
    <div className="upload-menu">
      <div className="upload-menu-header">
        <p className="eyebrow">Publish</p>
        <h4>Upload Details</h4>
        {target && !mixedScreens && (
          <span className="upload-menu-target" title="Save and Upload use this screen">
            <ScreenIcon view={target} />
            {target.label}
          </span>
        )}
      </div>
      <ClipDetailsFields
        title={clipTitle}
        onTitleChange={(title) => onDetailsChange({ title })}
        game={game}
        onGameChange={(nextGame) => onDetailsChange({ game: nextGame })}
        tags={tags}
        onTagsChange={(nextTags) => onDetailsChange({ tags: nextTags })}
        visibility={visibility}
        onVisibilityChange={(nextVisibility) => onDetailsChange({ visibility: nextVisibility })}
        friendsOptions={friendsOptions}
      />
      <div className="upload-menu-actions">
          {session && (
            <Button
              variant={"contained"}
              onClick={() => uploadClip(clipTitle)}
              disabled={uploading || saving || emptyRange}
              loading={uploading}
              loadingPosition="start"
            >
            {uploading ? "Uploading…" : "Upload"}
          </Button>)}
        <Button
          variant={session ? "outlined" : "contained"}
          onClick={() => saveClip(clipTitle)}
          disabled={uploading || saving || emptyRange}
          loading={saving}
          loadingPosition="start"
        >
          {saving ? "Saving…" : "Save"}
        </Button>
        {onDelete && (
          <Button
            variant={"contained"}
            color={"error"}
            endIcon={screens ? <ArrowDropDownIcon /> : undefined}
            onClick={(e) => (screens ? setDeleteAnchor(e.currentTarget) : onDelete(null))}
            disabled={uploading || saving}
          >
            Delete
          </Button>
        )}
      </div>
      {emptyRange && <p className="upload-menu-note">This screen has no video in the trimmed part. Move the trim later or pick another screen.</p>}
      {dialog}
      {screens && (
        <Menu anchorEl={deleteAnchor} open={Boolean(deleteAnchor)} onClose={() => setDeleteAnchor(null)}>
          {screens.map((view) => (
            <MenuItem
              key={view.path}
              className="delete-menu-item"
              disabled={view.path === clip.path}
              onClick={() => {
                setDeleteAnchor(null);
                onDelete(view);
              }}
            >
              <ScreenIcon view={view} />
              Delete {view.label.toLowerCase()}
              {view.path === clip.path && <span className="delete-menu-note">Holds the audio</span>}
            </MenuItem>
          ))}
          <Divider />
          <MenuItem
            className="delete-menu-item delete-menu-item--all"
            onClick={() => {
              setDeleteAnchor(null);
              onDelete(target, { screen });
            }}
          >
            <CenterFocusStrongIcon fontSize="small" />
            Keep only {target.label.toLowerCase()}
          </MenuItem>
          <MenuItem
            className="delete-menu-item delete-menu-item--all"
            onClick={() => {
              setDeleteAnchor(null);
              onDelete(null);
            }}
          >
            <DeleteSweepIcon fontSize="small" />
            Delete all screens
          </MenuItem>
        </Menu>
      )}
    </div>
  );
}

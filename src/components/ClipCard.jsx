import fallBackThumb from "../assets/thumbnail.svg";
import { useState, useEffect } from "react";

import MoreVertIcon from '@mui/icons-material/MoreVert';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import Tooltip from '@mui/material/Tooltip';
import CircularProgress from "@mui/material/CircularProgress";
import DesktopWindowsIcon from "@mui/icons-material/DesktopWindows";
import BookmarkIcon from "@mui/icons-material/Bookmark";
import CloudUploadIcon from "@mui/icons-material/CloudUpload";
import { getScreenCount } from "../../electron/utils/clipManifest.js";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function ClipCard({ clip, baseFolder, onClick, onContextMenuAction, onDelete, onRename }) {
  const [thumbSrc, setThumbSrc] = useState(() => getThumbUrl(clip.thumbnailPath) || fallBackThumb);
  const [hasThumb, setHasThumb] = useState(Boolean(clip.thumbnailPath));
  const [screenCount, setScreenCount] = useState(1);
  const [groupVersion, setGroupVersion] = useState(0);

  useEffect(() => {
    if (!clip.groupPath) {
      setScreenCount(1);
      return undefined;
    }

    let mounted = true;
    window.clipx?.getClipGroup?.(clip.path)
      .then((group) => {
        if (mounted) {
          setScreenCount(group ? getScreenCount(group.files) : 1);
        }
      })
      .catch((error) => console.error("Failed to load the clip's screens:", error));

    return () => {
      mounted = false;
    };
  }, [clip.path, clip.groupPath, clip.modifiedAt, groupVersion]);

  useEffect(() => {
    if (screenCount < 2 || typeof window.clipx?.onLocalClipIndexChanged !== "function") {
      return undefined;
    }

    return window.clipx.onLocalClipIndexChanged((event) => {
      if (event?.type === "removed" && event.clip?.groupPath === clip.groupPath) {
        setGroupVersion((version) => version + 1);
      }
    });
  }, [screenCount, clip.groupPath]);

  function getURL() {
    return `clipx://video?path=${encodeURIComponent(clip.path)}`;
  }

  useEffect(() => {
    let mounted = true;

    const cachedThumbUrl = getThumbUrl(clip.thumbnailPath);
    if (cachedThumbUrl) {
      setThumbSrc(cachedThumbUrl);
      setHasThumb(true);
      return () => {
        mounted = false;
      };
    }

    setThumbSrc(fallBackThumb);
    setHasThumb(false);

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
          setHasThumb(true);
        }
      })
      .catch((error) => {
        console.error("Failed to load thumbnail:", error);
      });

    return () => {
      mounted = false;
    };
  }, [baseFolder, clip.path, clip.thumbnailPath]);

  const fullDate = new Date(clip.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" });
  const isRecent = Date.now() - new Date(clip.createdAt) < WEEK_MS;

  return (
    <div className={`clip-card ${hasThumb ? "" : "no-thumb"} ${screenCount > 1 ? "clip-card--stacked" : ""}`} onClick={onClick} onContextMenu={(e) => {
      e.preventDefault();
      onContextMenuAction(clip, { x: e.clientX, y: e.clientY });
    }}>
        {hasThumb ? (
          <img src={thumbSrc} className="clip-thumb" />
        ) : (
          <div className="thumb-placeholder" />
        )}
        <div className="clip-badges">
          {clip.isNew && <span className="clip-new-badge">New</span>}
          {clip.collection === "saved" && (
            <span className="clip-icon-badge" title="Saved clip">
              <BookmarkIcon sx={{ fontSize: 16 }} />
            </span>
          )}
          {clip.uploaded && (
            <span className="clip-icon-badge" title="Uploaded to your Library">
              <CloudUploadIcon sx={{ fontSize: 16 }} />
            </span>
          )}
        </div>
        {clip.collection === "saved" && (
          <div className="clip-card-actions">
            <Tooltip title="Rename clip">
              <button
                type="button"
                className="clip-card-action"
                aria-label="Rename clip"
                onClick={(e) => {
                  e.stopPropagation();
                  onRename(clip);
                }}
              >
                <EditIcon />
              </button>
            </Tooltip>
            <Tooltip title="Delete clip">
              <button
                type="button"
                className="clip-card-action danger"
                aria-label="Delete clip"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(clip);
                }}
              >
                <DeleteIcon />
              </button>
            </Tooltip>
          </div>
        )}
        {screenCount > 1 && (
          <span className="clip-screens-badge" title={`${screenCount} screens`}>
            <DesktopWindowsIcon sx={{ fontSize: 14 }} />
            {screenCount}
          </span>
        )}
      <div style={{ flex: 1, display: "flex", flexDirection: "row", justifyContent: "space-between", width: "100%", alignItems: "center", gap: "8px" }}>
        <div className="clip-text">
          <div className="clip-name" title={clip.name}>{clip.name}</div>
          <div className="clip-meta">
            {clip.gameName && (
              <>
                <span className="clip-game" title={clip.gameName}>{clip.gameName}</span>
                <span>·</span>
              </>
            )}
            <span>{formatSize(clip.size)}</span>
            <span>·</span>
            <span title={fullDate}>{isRecent ? formatDate(clip.createdAt) : fullDate}</span>
          </div>
        </div>
        <div style={{ position: "relative", flexShrink: 0 }}>
          <MoreVertIcon className="clip-options-icon" style={{ flexShrink: 0 }} onClick={(e) => {
            e.stopPropagation();
            onContextMenuAction(clip, { x: e.clientX, y: e.clientY });
          }} />
        </div>
      </div>
    </div>
  );
}

export default ClipCard;

export function PendingClipCard({ clip }) {
  return (
    <div className="clip-card clip-card-pending" aria-busy="true">
      <div className="thumb-placeholder clip-pending-thumb">
        <CircularProgress size={26} />
      </div>
      <div>
        <div className="clip-name">Generating audio tracks…</div>
        <div className="clip-date">{[clip.gameName, formatDate(clip.createdAt)].filter(Boolean).join(" · ")}</div>
      </div>
    </div>
  );
}

function getThumbUrl(thumbPath) {
  return thumbPath ? `clipx://image?path=${encodeURIComponent(thumbPath)}` : null;
}

const SIZE_UNITS = ["KB", "MB", "GB", "TB"];

export function formatSize(bytes) {
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1000 && unit < SIZE_UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit > 0 && size < 10 ? 1 : 0)} ${SIZE_UNITS[unit]}`;
}

export function formatDate(dateStr) {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = Math.floor((now - date) / 1000); // in seconds

  if (diff < 60) {
    return "just now";
  }
  if (diff < 3600) {
    const time = Math.floor(diff / 60);
    return `${time} minute${time !== 1 ? "s" : ""} ago`;
  }
  if (diff < 86400) {
    const time = Math.floor(diff / 3600);
    return `${time} hour${time !== 1 ? "s" : ""} ago`;
  }
  if (diff < 604800) {
    const time = Math.floor(diff / 86400);
    return `${time} day${time !== 1 ? "s" : ""} ago`;
  }
  if (diff < 2419200) {
    const time = Math.floor(diff / 604800);
    return `${time} week${time !== 1 ? "s" : ""} ago`;
  }
  if (diff < 29030400) {
    const time = Math.floor(diff / 2419200);
    return `${time} month${time !== 1 ? "s" : ""} ago`;
  }
  const time = Math.floor(diff / 29030400);
  return `${time} year${time !== 1 ? "s" : ""} ago`;
}

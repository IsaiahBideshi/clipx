import "./notifications.css";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import Popover from "@mui/material/Popover";
import NotificationsNoneIcon from "@mui/icons-material/NotificationsNone";
import CloseIcon from "@mui/icons-material/Close";
import CheckIcon from "@mui/icons-material/Check";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import PauseIcon from "@mui/icons-material/Pause";
import BookmarkIcon from "@mui/icons-material/Bookmark";
import VideoLibraryIcon from "@mui/icons-material/VideoLibrary";
import { copyText } from "../lib/clipboard.js";
import { getAccountInitials } from "../lib/accountApi.js";
import { useNotifications } from "../lib/notifications.js";
import { getNotificationContent } from "../lib/notificationItems.js";
import { formatDate } from "./ClipCard.jsx";

const RUNNING_TEXT = { save: "Saving ", upload: "Uploading ", download: "Downloading " };
const CANCEL_TEXT = {
  save: { question: "Cancel Save?", cancel: "Cancel save", keep: "Keep saving" },
  upload: { question: "Cancel Upload?", cancel: "Cancel upload", keep: "Keep uploading" },
  download: { question: "Cancel Download?", cancel: "Cancel download", keep: "Keep downloading" },
};

function isRunning(item) {
  return item.status === "saving" || item.status === "uploading" || item.status === "downloading";
}

export default function NotificationsMenu({ session, localItems, setLocalItems }) {
  const navigate = useNavigate();
  const [anchor, setAnchor] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [confirmCancelKey, setConfirmCancelKey] = useState(null);
  const copiedTimeoutRef = useRef(null);
  const { notifications, unseenCount, markSeen, dismiss, dismissAll, respond } = useNotifications(session);

  const running = localItems.some(isRunning);
  const transfers = localItems.filter((item) => isRunning(item) && item.progress != null);
  const transferProgress = transfers.length
    ? transfers.reduce((sum, item) => sum + item.progress, 0) / transfers.length
    : null;
  const unseen = unseenCount + localItems.filter((item) => !isRunning(item) && !item.seen).length;
  const items = [
    ...localItems.map((item) => ({ ...item, key: `${item.kind}:${item.id}`, time: item.createdAt })),
    ...notifications.map((item) => ({ ...item, kind: "notification", key: item.id, time: item.created_at })),
  ].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const canClear = notifications.some((item) => item.type !== "friend_request") || localItems.some((item) => !isRunning(item));
  const title = unseen ? `Notifications (${unseen} new)` : "Notifications";

  function markAllSeen() {
    markSeen();
    setLocalItems((prev) => (prev.some((item) => !isRunning(item) && !item.seen)
      ? prev.map((item) => (isRunning(item) ? item : { ...item, seen: true }))
      : prev));
  }

  function handleOpen(event) {
    setAnchor(event.currentTarget);
    markAllSeen();
  }

  function handleClose() {
    setAnchor(null);
    stopConfirmingCancel();
    markAllSeen();
  }

  function startConfirmingCancel(item) {
    stopConfirmingCancel();
    item.pause?.();
    setConfirmCancelKey(item.key);
  }

  function stopConfirmingCancel() {
    items.find((item) => item.key === confirmCancelKey)?.resume?.();
    setConfirmCancelKey(null);
  }

  function dismissLocal(key) {
    setLocalItems((prev) => prev.filter((item) => `${item.kind}:${item.id}` !== key));
  }

  function handleClearAll() {
    setLocalItems((prev) => prev.filter(isRunning));
    dismissAll();
  }

  function handleOpenNotification(notification, content) {
    handleClose();
    navigate(content.link);
    if (notification.type !== "friend_request") {
      dismiss(notification);
    }
  }

  function handleView(link) {
    handleClose();
    navigate(link);
  }

  function handleOpenProblem(item) {
    handleClose();
    navigate("/recording");
    dismissLocal(item.key);
  }

  async function handleCopyLink(item) {
    if (!(await copyText(item.shareUrl))) return;

    setCopiedId(item.key);
    clearTimeout(copiedTimeoutRef.current);
    copiedTimeoutRef.current = setTimeout(() => setCopiedId(null), 2000);
  }

  function renderDismiss(onClick) {
    return (
      <button type="button" className="notification-icon-button" aria-label="Dismiss" title="Dismiss" onClick={onClick}>
        <CloseIcon />
      </button>
    );
  }

  function renderNotification(item) {
    const content = getNotificationContent(item);
    const Main = content.link ? "button" : "div";

    return (
      <li key={item.key} className={`notification-item${content.link ? " is-link" : ""}`}>
        <Main
          {...(content.link ? { type: "button", onClick: () => handleOpenNotification(item, content) } : {})}
          className="notification-main"
        >
          <span className="notification-person" aria-hidden="true">
            <span className="account-avatar notification-avatar">
              {item.actor?.avatar_url ? <img src={item.actor.avatar_url} alt="" /> : getAccountInitials(item.actor)}
            </span>
            {content.badge && <span className="notification-badge">{content.badge}</span>}
          </span>
          <span className="notification-body">
            <span className="notification-text">
              {content.before}<strong>{content.name}</strong>{content.after}{content.title && <strong>{content.title}</strong>}
            </span>
            {content.detail ? (
              <span className="notification-detail notification-excerpt" title={content.detail}>
                <span>{content.detail}</span>
                <span>· {formatDate(item.created_at)}</span>
              </span>
            ) : (
              <span className="notification-detail">
                {content.linkLabel && <span className="notification-link-label">{content.linkLabel} · </span>}
                {formatDate(item.created_at)}
              </span>
            )}
          </span>
        </Main>
        <div className="notification-actions">
          {item.type === "friend_request" ? (
            <>
              <button type="button" className="notification-icon-button accept" aria-label="Accept" title="Accept" onClick={() => respond(item, true)}>
                <CheckIcon />
              </button>
              <button type="button" className="notification-icon-button decline" aria-label="Decline" title="Decline" onClick={() => respond(item, false)}>
                <CloseIcon />
              </button>
            </>
          ) : renderDismiss(() => dismiss(item))}
        </div>
      </li>
    );
  }

  function renderProblem(item) {
    return (
      <li key={item.key} className="notification-item is-link">
        <button type="button" className="notification-main" onClick={() => handleOpenProblem(item)}>
          <span className={`notification-status ${item.resolved ? "saved" : "failed"}`}>
            {item.resolved ? <CheckIcon /> : <ErrorOutlineIcon />}
          </span>
          <span className="notification-body">
            <span className="notification-text">
              <strong>{item.title}</strong>{item.detail && `. ${item.detail}`}
            </span>
            <span className="notification-detail">
              <span className="notification-link-label">View in Recording · </span>
              {formatDate(item.createdAt)}
            </span>
          </span>
        </button>
        <div className="notification-actions">
          {renderDismiss(() => dismissLocal(item.key))}
        </div>
      </li>
    );
  }

  function renderLocalItem(item) {
    const failedText = item.error || (item.kind === "save" ? "Save failed." : "Upload failed.");
    let detail = null;
    if (item.status === "failed") {
      detail = <span className="notification-detail failed" title={failedText}>{failedText}</span>;
    } else if (item.status === "saved") {
      detail = <span className="notification-detail">Saved to your Saved Clips</span>;
    } else if (item.status === "downloaded") {
      detail = <span className="notification-detail">Downloaded</span>;
    } else if (item.status === "uploaded") {
      const text = item.shareUrl ? "Uploaded!" : "Uploaded. Only public clips get a share link.";
      detail = <span className="notification-detail" title={text}>{text}</span>;
    }
    const confirmingCancel = isRunning(item) && confirmCancelKey === item.key;
    const cancelText = CANCEL_TEXT[item.kind];
    const paused = confirmingCancel && item.kind === "download";

    return (
      <li key={item.key} className="notification-item">
        <div className="notification-main">
          <span className={`notification-status ${item.status}`}>
            {isRunning(item) && (paused ? <PauseIcon /> : <span className="notification-spinner" />)}
            {(item.status === "saved" || item.status === "uploaded" || item.status === "downloaded") && <CheckIcon />}
            {item.status === "failed" && <ErrorOutlineIcon />}
          </span>
          <span className="notification-body">
            <span className="notification-text notification-name">
              {confirmingCancel ? cancelText.question : (
                <>
                  {isRunning(item) && (item.rendering ? "Preparing " : RUNNING_TEXT[item.kind])}
                  <strong>{item.name}</strong>
                </>
              )}
            </span>
            {isRunning(item) && item.progress != null && (
              <span className="notification-progress-row">
                <span className="notification-progress determinate" style={{ "--progress": `${item.progress}%` }} />
                <span className="notification-detail">{item.progress}%</span>
              </span>
            )}
            {isRunning(item) && item.progress == null && <span className="notification-progress" />}
            {!isRunning(item) && detail}
            {!isRunning(item) && item.status !== "failed" && (
              <span className="notification-buttons">
                {item.status === "downloaded" && (
                  <button type="button" className="notification-copy" onClick={() => window.clipx?.openInExplorer?.(item.path)}>
                    <FolderOpenIcon />
                    Show in folder
                  </button>
                )}
                {item.savedPath && (
                  <button type="button" className="notification-copy" onClick={() => handleView(`/?saved=${encodeURIComponent(item.savedPath)}`)}>
                    <BookmarkIcon />
                    View in Saved
                  </button>
                )}
                {item.clipId && (
                  <button type="button" className="notification-copy" onClick={() => handleView(`/library?clip=${item.clipId}`)}>
                    <VideoLibraryIcon />
                    View in Library
                  </button>
                )}
                {item.shareUrl && (
                  <button
                    type="button"
                    className={`notification-copy ${copiedId === item.key ? "copied" : ""}`}
                    onClick={() => handleCopyLink(item)}
                  >
                    {copiedId === item.key ? <CheckIcon /> : <ContentCopyIcon />}
                    {copiedId === item.key ? "Copied" : "Copy link"}
                  </button>
                )}
              </span>
            )}
          </span>
        </div>
        {isRunning(item) && item.cancel && (
          <div className="notification-actions">
            {confirmingCancel ? (
              <>
                <button
                  type="button"
                  className="notification-icon-button accept"
                  aria-label={cancelText.cancel}
                  title={cancelText.cancel}
                  onClick={() => {
                    item.cancel();
                    dismissLocal(item.key);
                  }}
                >
                  <CheckIcon />
                </button>
                <button
                  type="button"
                  className="notification-icon-button decline"
                  aria-label={cancelText.keep}
                  title={cancelText.keep}
                  autoFocus
                  onClick={stopConfirmingCancel}
                >
                  <CloseIcon />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="notification-icon-button"
                aria-label={cancelText.cancel}
                title={cancelText.cancel}
                onClick={() => startConfirmingCancel(item)}
              >
                <CloseIcon />
              </button>
            )}
          </div>
        )}
        {!isRunning(item) && (
          <div className="notification-actions">
            {renderDismiss(() => dismissLocal(item.key))}
          </div>
        )}
      </li>
    );
  }

  return (
    <>
      <button
        type="button"
        className={`nav-link nav-link--icon nav-notifications${anchor ? " active" : ""}${running ? " is-running" : ""}`}
        aria-label={title}
        title={title}
        onClick={anchor ? handleClose : handleOpen}
      >
        <span className="nav-notifications-icon">
          <NotificationsNoneIcon fontSize="small" />
          {running && (
            <span
              className={`nav-notifications-ring${transferProgress != null ? " determinate" : ""}`}
              style={transferProgress != null ? { "--ring-progress": `${transferProgress}%` } : undefined}
            />
          )}
          {unseen > 0 && <span className="nav-notifications-badge">{unseen > 99 ? "99+" : unseen}</span>}
        </span>
      </button>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={handleClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ paper: { className: "notifications-panel" } }}
      >
        <div className="notifications-header">
          <span className="notifications-title">Notifications</span>
          {canClear && (
            <button type="button" className="notifications-clear" onClick={handleClearAll}>
              Clear all
            </button>
          )}
        </div>
        {items.length ? (
          <ul className="notifications-list">
            {items.map((item) => {
              if (item.kind === "notification") return renderNotification(item);
              if (item.kind === "recording") return renderProblem(item);
              return renderLocalItem(item);
            })}
          </ul>
        ) : (
          <p className="notifications-empty">You're all caught up.</p>
        )}
      </Popover>
    </>
  );
}

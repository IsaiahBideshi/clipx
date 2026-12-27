import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Divider, Menu, MenuItem } from "@mui/material";
import CheckIcon from "@mui/icons-material/Check";
import DeleteIcon from "@mui/icons-material/Delete";
import DownloadIcon from "@mui/icons-material/Download";
import EditIcon from "@mui/icons-material/Edit";
import FileOpenIcon from "@mui/icons-material/FileOpen";
import FolderIcon from "@mui/icons-material/Folder";
import LinkIcon from "@mui/icons-material/Link";
import VideoLibraryIcon from "@mui/icons-material/VideoLibrary";
import { copyText } from "../lib/clipboard.js";

export default function ClipContextMenu({ position, onClose, onOpen, onOpenInExplorer, onGoToUpload, shareUrl, onDownload, onEdit, onRename, onDelete, disabled = false }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;

    const timer = setTimeout(onClose, 1000);
    return () => clearTimeout(timer);
  }, [copied]);

  function closeThen(action) {
    return () => {
      flushSync(onClose);
      action();
    };
  }

  return (
    <Menu
      open
      onClose={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
      anchorReference="anchorPosition"
      anchorPosition={{ top: position.y, left: position.x }}
      transformOrigin={{ vertical: "top", horizontal: "left" }}
      data-disable-global-hotkeys
    >
      {onOpen && (
        <MenuItem className="clip-context-menu-item" onClick={closeThen(onOpen)}>
          <FileOpenIcon fontSize="small" />
          Open
        </MenuItem>
      )}
      {onOpenInExplorer && (
        <MenuItem className="clip-context-menu-item" onClick={closeThen(onOpenInExplorer)}>
          <FolderIcon fontSize="small" />
          Open in Explorer
        </MenuItem>
      )}
      {onGoToUpload && (
        <MenuItem className="clip-context-menu-item" onClick={closeThen(onGoToUpload)}>
          <VideoLibraryIcon fontSize="small" />
          Go to upload
        </MenuItem>
      )}

      {onOpen && (shareUrl || onDownload) && <Divider />}
      {shareUrl && (
        <MenuItem className="clip-context-menu-item" onClick={async () => setCopied(await copyText(shareUrl))}>
          {copied ? <CheckIcon fontSize="small" /> : <LinkIcon fontSize="small" />}
          {copied ? "Copied!" : "Copy link"}
        </MenuItem>
      )}
      {onDownload && (
        <MenuItem className="clip-context-menu-item" onClick={closeThen(onDownload)}>
          <DownloadIcon fontSize="small" />
          Download
        </MenuItem>
      )}

      {(onEdit || onRename || onDelete) && <Divider />}
      {onEdit && (
        <MenuItem className="clip-context-menu-item" disabled={disabled} onClick={closeThen(onEdit)}>
          <EditIcon fontSize="small" />
          Edit details
        </MenuItem>
      )}
      {onRename && (
        <MenuItem className="clip-context-menu-item" disabled={disabled} onClick={closeThen(onRename)}>
          <EditIcon fontSize="small" />
          Rename
        </MenuItem>
      )}
      {onDelete && (
        <MenuItem className="delete-menu-item" disabled={disabled} onClick={closeThen(onDelete)}>
          <DeleteIcon fontSize="small" />
          Delete
        </MenuItem>
      )}
    </Menu>
  );
}

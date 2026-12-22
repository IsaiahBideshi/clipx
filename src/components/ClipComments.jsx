import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../lib/supabase.js";
import { COMMENT_MAX_LENGTH, fetchAllRows, findMentionQuery, formatTime, splitMentions } from "../lib/clipSocial.js";
import { formatDate } from "./ClipCard.jsx";
import UserAvatar from "./UserAvatar.jsx";
import "./clipsocial.css";

const MAX_SUGGESTIONS = 5;
const CONNECTION_ERROR = "Check your connection and try again.";

async function fetchComments(clipId) {
  const comments = await fetchAllRows(() => supabase
    .from("clip_comments")
    .select("id, body, at_seconds, mentions, created_at, user:users!user_id(id, username, avatar_url)", { count: "exact" })
    .eq("clip_id", clipId)
    .order("created_at")
    .order("id"));

  const mentionedIds = Array.from(new Set(comments.flatMap((comment) => comment.mentions)));
  let users = [];
  if (mentionedIds.length) {
    const { data: mentionedUsers, error: usersError } = await supabase
      .from("users")
      .select("id, username")
      .in("id", mentionedIds);
    if (usersError) {
      console.error("Failed to load mentioned users:", usersError);
    }
    users = (mentionedUsers || []).filter((user) => user.username);
  }
  return comments.map((comment) => ({
    ...comment,
    mentions: users.filter((user) => comment.mentions.includes(user.id)),
  }));
}

async function fetchMentionableUsers(clipId) {
  const { data, error } = await supabase.rpc("list_mentionable_users", { target_clip_id: clipId });
  if (error) {
    throw error;
  }
  return data;
}

export function useClipComments(clip, userId, enabled) {
  return useQuery({
    queryKey: ["clipSocial", "comments", userId, clip.id],
    queryFn: () => fetchComments(clip.id),
    enabled,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
}

export function isCommentActive(comment, time) {
  return comment.at_seconds != null && time >= comment.at_seconds - 0.05 && time < comment.at_seconds + 2;
}

function scrollToComment(element) {
  element?.scrollIntoView({ block: "nearest" });
}

export function LockedComments() {
  return (
    <aside className="clip-comments" aria-label="Comments">
      <div className="clip-comments-panel">
        <div className="clip-comments-header">
          <h3>Comments</h3>
        </div>
        <p className="clip-comments-empty">You aren't permitted to make or see comments.</p>
      </div>
    </aside>
  );
}

export default function ClipComments({ clip, userId, query, time, hidden, onChange, onPause, onSeek }) {
  const queryClient = useQueryClient();
  const { data: comments, isError, refetch } = query;
  const boxRef = useRef(null);
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState([]);
  const [closedAt, setClosedAt] = useState(null);
  const [highlighted, setHighlighted] = useState(0);
  const [pinned, setPinned] = useState(false);
  const [posting, setPosting] = useState(false);
  const [savingAccess, setSavingAccess] = useState(false);
  const [error, setError] = useState("");
  const [focusedId, setFocusedId] = useState(clip.openComment);

  const access = clip.comment_access ?? "friends";
  const off = access === "off";
  const isOwner = clip.owner_id === userId;
  const body = draft.trim();

  const { data: people = [] } = useQuery({
    queryKey: ["clipSocial", "mentionable", userId, clip.id],
    queryFn: () => fetchMentionableUsers(clip.id),
    enabled: !off && Boolean(draft),
    staleTime: 0,
  });
  const mention = findMentionQuery(draft.slice(0, caret));
  const suggestions = mention && mention.start !== closedAt
    ? people.filter((user) => user.username.toLowerCase().startsWith(mention.text)).slice(0, MAX_SUGGESTIONS)
    : [];
  const selected = Math.min(highlighted, suggestions.length - 1);

  useEffect(() => {
    if (comments) onChange({ comments: off ? 0 : comments.length });
  }, [comments, off]);

  function updateDraft(event) {
    setDraft(event.target.value);
    setCaret(event.target.selectionStart);
    setHighlighted(0);
  }

  function writeDraft(text, position) {
    flushSync(() => {
      setDraft(text);
      setCaret(position);
    });
    boxRef.current.focus();
    boxRef.current.setSelectionRange(position, position);
  }

  function pickMention(user) {
    const before = `${draft.slice(0, mention.start)}@${user.username} `;
    setPicked((current) => [user, ...current]);
    setClosedAt(mention.start);
    writeDraft((before + draft.slice(caret)).slice(0, COMMENT_MAX_LENGTH), before.length);
  }

  function reply(user) {
    const text = `@${user.username} `;
    setPicked([user]);
    setClosedAt(0);
    writeDraft(text, text.length);
  }

  function handleKeyDown(event) {
    if (event.nativeEvent.isComposing) return;

    if (suggestions.length && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) {
      event.preventDefault();
      if (event.key === "ArrowDown") {
        setHighlighted((selected + 1) % suggestions.length);
      } else if (event.key === "ArrowUp") {
        setHighlighted((selected - 1 + suggestions.length) % suggestions.length);
      } else if (event.key === "Escape") {
        setClosedAt(mention.start);
      } else {
        pickMention(suggestions[selected]);
      }
      return;
    }
    if (event.key === "Escape") {
      event.currentTarget.blur();
    }
    if (event.key === "Enter" && !event.shiftKey) {
      post(event);
    }
  }

  async function post(event) {
    event.preventDefault();
    if (!body || posting) return;

    setPosting(true);
    setError("");
    const { data: commentId, error: postError } = await supabase.rpc("add_clip_comment", {
      target_clip_id: clip.id,
      body,
      at_seconds: pinned ? Math.round(time * 100) / 100 : null,
      mentions: splitMentions(body, [...picked, ...people]).filter((part) => part.user).map((part) => part.user.id),
    });
    setPosting(false);
    if (postError) {
      console.error("Failed to post the comment:", postError);
      setError(postError.code === "P0001" ? postError.message : `Couldn't post your comment. ${CONNECTION_ERROR}`);
      return;
    }

    setDraft("");
    setPicked([]);
    setClosedAt(null);
    setPinned(false);
    setFocusedId(commentId);
    refetch();
  }

  async function remove(commentId) {
    setError("");
    const { error: deleteError } = await supabase.from("clip_comments").delete().eq("id", commentId);
    if (deleteError) {
      console.error("Failed to delete the comment:", deleteError);
      setError(`Couldn't delete the comment. ${CONNECTION_ERROR}`);
      return;
    }
    queryClient.setQueryData(["clipSocial", "comments", userId, clip.id], (list) => list?.filter((comment) => comment.id !== commentId));
    refetch();
  }

  async function changeAccess(event) {
    const value = event.target.value;
    event.target.blur();
    setError("");
    onChange({ comment_access: value });
    setSavingAccess(true);
    const { error: accessError } = await supabase.from("clips").update({ comment_access: value }).eq("id", clip.id);
    setSavingAccess(false);
    if (accessError) {
      console.error("Failed to change who can comment:", accessError);
      onChange({ comment_access: access });
      setError(`Couldn't change who can comment. ${CONNECTION_ERROR}`);
    }
  }

  function renderComment(comment) {
    const { user } = comment;
    return (
      <li
        key={comment.id}
        ref={comment.id === focusedId ? scrollToComment : undefined}
        className={`clip-comment${isCommentActive(comment, time) ? " active" : ""}`}
      >
        <UserAvatar user={user} className="clip-comment-avatar" />
        <div className="clip-comment-content">
          <div className="clip-comment-author">
            <strong>{user.username || "Someone"}</strong>
            {user.id === clip.owner_id && <span className="clip-comment-owner">Owner</span>}
            <span className="clip-comment-date">{formatDate(comment.created_at)}</span>
          </div>
          <p className="clip-comment-body">
            {comment.at_seconds != null && (
              <button
                type="button"
                className="clip-comment-time"
                aria-label={`Jump to ${formatTime(comment.at_seconds)}`}
                onClick={() => onSeek(comment.at_seconds)}
              >
                {formatTime(comment.at_seconds)}
              </button>
            )}
            {splitMentions(comment.body, comment.mentions).map((part, index) => (
              part.user ? <span key={index} className="clip-comment-mention">{part.text}</span> : part.text
            ))}
          </p>
          <div className="clip-comment-actions">
            {user.id !== userId && user.username && (
              <button type="button" onClick={() => reply(user)}>Reply</button>
            )}
            {(isOwner || user.id === userId) && (
              <button type="button" className="danger" onClick={() => remove(comment.id)}>Delete</button>
            )}
          </div>
        </div>
      </li>
    );
  }

  return (
    <aside className="clip-comments" aria-label="Comments" hidden={hidden}>
      <div className="clip-comments-panel">
        <div className="clip-comments-header">
          <h3>Comments</h3>
          {comments && <span>{comments.length}</span>}
        </div>
        {isOwner && (
          <label className="clip-comments-access">
            Who can comment
            <select value={access} disabled={savingAccess} onChange={changeAccess}>
              <option value="friends">Friends</option>
              <option value="tagged">Tagged friends</option>
              <option value="off">Nobody</option>
            </select>
          </label>
        )}

        <div className="clip-comments-list">
          {off && (
            <p className="clip-comments-empty">
              Comments are off.
              {comments?.length > 0 && ` The ${comments.length} already here stay${comments.length === 1 ? "s" : ""} hidden until you turn them back on.`}
            </p>
          )}
          {!off && isError && !comments && (
            <p className="clip-comments-empty">
              Couldn't load the comments. <button type="button" onClick={() => refetch()}>Try again</button>
            </p>
          )}
          {!off && comments?.length === 0 && (
            <p className="clip-comments-empty">No comments yet. Pause on a good moment and pin the first one to it.</p>
          )}
          {!off && comments?.length > 0 && <ul>{comments.map(renderComment)}</ul>}
        </div>

        {error && <p className="clip-social-error" role="alert">{error}</p>}
        {!off && (
          <form className="clip-comments-form" onSubmit={post}>
            {suggestions.length > 0 && (
              <ul className="clip-mention-list" id="clip-mention-list" role="listbox" aria-label="People to mention">
                {suggestions.map((user, index) => (
                  <li
                    key={user.id}
                    id={`clip-mention-${index}`}
                    role="option"
                    aria-selected={index === selected}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pickMention(user);
                    }}
                    onMouseEnter={() => setHighlighted(index)}
                  >
                    <UserAvatar user={user} className="clip-comment-avatar" />
                    <span>{user.username}</span>
                  </li>
                ))}
              </ul>
            )}
            <textarea
              ref={boxRef}
              value={draft}
              rows={2}
              maxLength={COMMENT_MAX_LENGTH}
              readOnly={posting}
              placeholder="Add a comment"
              aria-label="Add a comment"
              aria-autocomplete="list"
              aria-controls={suggestions.length ? "clip-mention-list" : undefined}
              aria-activedescendant={suggestions.length ? `clip-mention-${selected}` : undefined}
              onFocus={onPause}
              onChange={updateDraft}
              onSelect={(e) => setCaret(e.target.selectionStart)}
              onKeyDown={handleKeyDown}
            />
            <div className="clip-comments-submit">
              <label>
                <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
                Pin to {formatTime(time)}
              </label>
              <button type="submit" disabled={!body || posting}>{posting ? "Posting..." : "Comment"}</button>
            </div>
          </form>
        )}
      </div>
    </aside>
  );
}

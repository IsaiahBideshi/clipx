import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Popover from "@mui/material/Popover";
import AddReactionOutlinedIcon from "@mui/icons-material/AddReactionOutlined";
import { supabase } from "../lib/supabase.js";
import { REACTIONS, countReactions, fetchAllRows, formatReactors } from "../lib/clipSocial.js";
import { formatCount } from "../lib/clipViews.js";
import "./clipsocial.css";

const pendingSaves = new Map();

async function fetchReactions(clipId) {
  await pendingSaves.get(clipId);
  return fetchAllRows(() => supabase
    .from("clip_reactions")
    .select("emoji, user:users!user_id(id, username)", { count: "exact" })
    .eq("clip_id", clipId)
    .order("created_at")
    .order("id"));
}

export default function ClipReactions({ clip, userId, onChange }) {
  const queryKey = ["clipSocial", "reactions", userId, clip.id];
  const queryClient = useQueryClient();
  const [anchor, setAnchor] = useState(null);
  const [error, setError] = useState("");
  const { data: rows } = useQuery({
    queryKey,
    queryFn: () => fetchReactions(clip.id),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });

  useEffect(() => {
    if (!rows) return;
    onChange({
      reactions: rows.length,
      reaction_counts: countReactions(rows),
      my_reactions: rows.filter((row) => row.user.id === userId).map((row) => row.emoji),
    });
  }, [rows]);

  async function save(emoji, added) {
    const row = { clip_id: clip.id, user_id: userId, emoji };
    const { error: saveError } = added
      ? await supabase.from("clip_reactions").insert(row)
      : await supabase.from("clip_reactions").delete().match(row);
    if (saveError) {
      console.error("Failed to save the reaction:", saveError);
      setError("Couldn't save your reaction. Check your connection and try again.");
    }
  }

  async function toggle(emoji) {
    setAnchor(null);
    setError("");
    await queryClient.cancelQueries({ queryKey });
    const isMine = (row) => row.emoji === emoji && row.user.id === userId;
    const current = queryClient.getQueryData(queryKey) ?? [];
    const added = !current.some(isMine);
    queryClient.setQueryData(queryKey, added
      ? [...current, { emoji, user: { id: userId } }]
      : current.filter((row) => !isMine(row)));
    const saving = Promise.resolve(pendingSaves.get(clip.id)).then(() => save(emoji, added));
    pendingSaves.set(clip.id, saving);
    await saving;
    if (pendingSaves.get(clip.id) === saving) {
      pendingSaves.delete(clip.id);
      queryClient.invalidateQueries({ queryKey });
    }
  }

  function getNames(emoji) {
    const people = (rows ?? []).filter((row) => row.emoji === emoji).map((row) => row.user);
    const others = people.filter((user) => user.id !== userId).map((user) => user.username || "Someone");
    return formatReactors(others.length < people.length ? ["You", ...others] : others);
  }

  const mine = clip.my_reactions ?? [];

  return (
    <>
      <div className="clip-reactions">
        {REACTIONS.filter(({ key }) => clip.reaction_counts?.[key]).map(({ key, emoji, name }) => {
          const names = getNames(key);
          return (
            <button
              key={key}
              type="button"
              className={`clip-reaction${mine.includes(key) ? " mine" : ""}`}
              aria-pressed={mine.includes(key)}
              aria-label={`${name}, ${clip.reaction_counts[key]}. ${names}`}
              title={names}
              disabled={!rows}
              onClick={() => toggle(key)}
            >
              <span className="clip-reaction-emoji">{emoji}</span>
              {formatCount(clip.reaction_counts[key])}
            </button>
          );
        })}
        <button
          type="button"
          className="clip-reaction-add"
          aria-label="Add a reaction"
          aria-haspopup="dialog"
          title="Add a reaction"
          disabled={!rows}
          onClick={(e) => setAnchor(e.currentTarget)}
        >
          <AddReactionOutlinedIcon />
        </button>
        {error && <span className="clip-social-error" role="alert">{error}</span>}
      </div>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "top", horizontal: "left" }}
        transformOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ paper: { className: "clip-reaction-picker", "aria-label": "Reactions", role: "dialog" } }}
        data-disable-global-hotkeys
      >
        {REACTIONS.map(({ key, emoji, name }) => (
          <button
            key={key}
            type="button"
            className={mine.includes(key) ? "mine" : undefined}
            aria-label={name}
            aria-pressed={mine.includes(key)}
            title={name}
            onClick={() => toggle(key)}
          >
            {emoji}
          </button>
        ))}
      </Popover>
    </>
  );
}

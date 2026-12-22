import {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import STOREDGAMES from "../data/games.json";
import { supabase } from '../lib/supabase.js';
import { useAuthSession } from "../lib/authSession.js";
import { loadAccountData } from "../lib/accountApi.js";
import { listClips, listUploadedGames, getClipShareUrl, getClipTagsError, deleteClip, getClipDownload, recordClipView, listClipViewers } from "../lib/clipsApi.js";
import { formatCount, formatViews } from "../lib/clipViews.js";
import { canSeeComments, getTopReactions } from "../lib/clipSocial.js";
import { isTextEntryActive } from '../lib/hotkeys.js';
import { useBackdropClose, useEscapeKey } from "../lib/modalClose.js";
import { useNavigate, useSearchParams } from "react-router-dom";

import CloseIcon from '@mui/icons-material/Close';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import Popover from '@mui/material/Popover';
import TextField from '@mui/material/TextField';
import AutoComplete from '@mui/material/Autocomplete';
import InputAdornment from '@mui/material/InputAdornment';
import SearchIcon from '@mui/icons-material/Search';
import { Button, Checkbox, CircularProgress, FormControlLabel } from "@mui/material";
import { OverlayScrollbarsComponent } from "overlayscrollbars-react";
import "overlayscrollbars/overlayscrollbars.css";

import "./library.css";
import fallBackThumb from "../assets/thumbnail.svg";
import VideoPlayer from "../components/VideoPlayer";
import { FilterPanel, PageHero } from "../components/PageFilters.jsx";
import TagsAutoComplete from "../components/TagsAutoComplete.jsx";
import ClipDetailsFields from "../components/ClipDetailsFields.jsx";
import ClipContextMenu from "../components/ClipContextMenu.jsx";
import ClipComments, { isCommentActive, LockedComments, useClipComments } from "../components/ClipComments.jsx";
import ClipReactions from "../components/ClipReactions.jsx";
import UserAvatar from "../components/UserAvatar.jsx";
import { formatDate } from "../components/ClipCard.jsx";
import { usePlayerPrefs } from "../lib/playerPrefs.js";
import { countFittingNames } from "../lib/tagNames.js";
import { searchGames, toGameOption } from "../lib/gameSearch.js";
import { useSearch } from "../lib/search.js";
import SearchField from "../components/SearchField.jsx";

const GRID_GAP = 20;
const MIN_CARD_WIDTH = 270;
const INITIAL_SKELETON_COUNT = 20;
const LIBRARY_PAGE_SIZE = 50;
const MAX_TAG_AVATARS = 3;
const VISIBILITY_LABELS = { public: "Public", friends: "Friends only", private: "Only you can see this" };
const GAME_BY_ID = new Map(STOREDGAMES.map((game) => [game.id, game]));

async function fetchLibraryClips(session, filters, offset = 0) {
  if (!session?.user?.id) {
    return { clips: [], count: 0 };
  }

  const query = {
    scope: "library",
    limit: LIBRARY_PAGE_SIZE,
    offset,
  };
  if (filters.title?.trim()) {
    query.title = filters.title.trim();
  }
  if (filters.game?.id) {
    query.gameId = filters.game.id;
  }
  if (filters.owner?.id) {
    query.ownerId = filters.owner.id;
  }
  if (filters.clipId) {
    query.clipId = filters.clipId;
  }
  if (filters.privateOnly) {
    query.private = "true";
  }
  if (filters.sort) {
    query.sort = filters.sort;
  }
  if (filters.tags?.length) {
    query.tagIds = filters.tags.filter((tag) => tag?.id).map((tag) => tag.id).join(",");
    query.tagLabels = JSON.stringify(filters.tags.filter((tag) => typeof tag === "string"));
  }

  const { data, error, count } = await listClips(session, query);
  if (error) {
    throw error;
  }

  const clips = data || [];
  let tags = [];
  let reactions = [];
  if (clips.length > 0) {
    const clipIds = clips.map((clip) => clip.id);
    const [tagsResult, reactionsResult] = await Promise.all([
      supabase.from("clip_tags").select("clip_id, user_id, label").in("clip_id", clipIds),
      supabase.from("clip_reactions").select("clip_id, emoji").eq("user_id", session.user.id).in("clip_id", clipIds),
    ]);
    if (tagsResult.error) {
      console.error("Failed to load clip tags:", tagsResult.error);
    }
    if (reactionsResult.error) {
      console.error("Failed to load your reactions:", reactionsResult.error);
    }
    tags = tagsResult.data || [];
    reactions = reactionsResult.data || [];
  }

  return {
    clips: clips.map((clip) => ({
      ...clip,
      tags: tags.filter((tag) => tag.clip_id === clip.id),
      my_reactions: reactions.filter((reaction) => reaction.clip_id === clip.id).map((reaction) => reaction.emoji),
    })),
    count: count ?? clips.length,
  };
}

function libraryClipsKey(userId, filters) {
  return [
    "library",
    "clips",
    "feed",
    userId,
    filters.title?.trim() || "",
    filters.game?.id ?? null,
    filters.owner?.id ?? null,
    (filters.tags || []).map((tag) => tag?.id ?? tag),
    Boolean(filters.privateOnly),
    filters.sort,
  ];
}

async function fetchFriendsOptions(userId) {
  if (!userId) {
    return [];
  }

  const { data, error } = await supabase
    .from("friendships")
    .select("user_id, friend_id")
    .eq("status", "accepted")
    .or(`user_id.eq.${userId},friend_id.eq.${userId}`);

  if (error || !data) {
    throw error || new Error("Failed to load friendships.");
  }

  const friendIds = data.map((f) => (f.user_id === userId ? f.friend_id : f.user_id));
  if (friendIds.length === 0) {
    return [];
  }

  const { data: friendsData, error: friendsError } = await supabase
    .from("users")
    .select("id, username")
    .in("id", friendIds);

  if (friendsError || !friendsData) {
    throw friendsError || new Error("Failed to load user records for friends.");
  }

  return friendIds
    .map((friendId) => {
      const friendInfo = friendsData.find((f) => f.id === friendId);
      if (!friendInfo) return null;
      return { id: friendId, label: friendInfo.username };
    })
    .filter(Boolean);
}

async function searchOwners(name) {
  const { data, error } = await supabase
    .from("users")
    .select("id, username")
    .ilike("username", `%${name}%`)
    .limit(8);

  if (error) {
    console.error("Failed to search users:", error);
    return [];
  }

  return (data || []).map((user) => ({ id: user.id, label: user.username }));
}

async function fetchUploadedGames(session) {
  const { data, error } = await listUploadedGames(session);
  if (error) {
    throw new Error(error);
  }
  return (data || []).map(toGameOption);
}

function matchOptions(options, input) {
  const text = input.trim().toLowerCase();
  return options.filter((option) => option.label.toLowerCase().includes(text));
}

function mergeOptions(...lists) {
  const seen = new Set();
  return lists.flat().filter((option) => {
    if (seen.has(option.id)) return false;
    seen.add(option.id);
    return true;
  });
}

async function downloadClip(session, clip, onDownloadQueueEvent) {
  const id = crypto.randomUUID();
  const name = clip.title || "Untitled clip";
  const { data, error } = await getClipDownload(session, clip.blob_name)
    .catch(() => ({ data: null, error: "Couldn't reach ClipX. Check your connection and try again." }));
  if (!data?.url) {
    onDownloadQueueEvent?.({ type: "startFailed", id, name, error: error || "Couldn't download this clip." });
    return;
  }

  const filePath = await window.clipx.pickDownloadPath({ id, fileName: data.fileName });
  if (!filePath) return;

  onDownloadQueueEvent?.({
    type: "started",
    id,
    name,
    path: filePath,
    pause: () => window.clipx.pauseDownload(id),
    resume: () => window.clipx.resumeDownload(id),
    cancel: () => window.clipx.cancelDownload(id),
  });
  const result = await window.clipx.downloadClip({ id, url: data.url });
  if (result?.ok) {
    onDownloadQueueEvent?.({ type: "success", id });
  } else if (!result?.cancelled) {
    onDownloadQueueEvent?.({ type: "failed", id, error: "Download failed. Check your connection and try again." });
  }
}

export default function Library({ onDownloadQueueEvent }) {
  const [selectedClip, setSelectedClip] = useState(null);
  const [failedClipId, setFailedClipId] = useState(null);
  const [editingClip, setEditingClip] = useState(null);
  const [clipToDelete, setClipToDelete] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftGame, setDraftGame] = useState(null);
  const [draftGameInput, setDraftGameInput] = useState("");
  const [draftTags, setDraftTags] = useState([]);
  const { options: gameOptions, loading: loadingGames } = useSearch(draftGameInput, searchGames);
  const [draftOwner, setDraftOwner] = useState(null);
  const [ownerInput, setOwnerInput] = useState("");
  const { options: ownerOptions, loading: loadingOwners } = useSearch(ownerInput, searchOwners);
  const [draftPrivateOnly, setDraftPrivateOnly] = useState(false);
  const [filters, setFilters] = useState({ title: "", game: null, tags: [], owner: null, privateOnly: false });
  const [sort, setSort] = useState("");
  const [showComments, setShowComments] = useState(true);
  const { session, loading: loadingSession } = useAuthSession();

  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const userId = session?.user?.id;
  const clipsQuery = useInfiniteQuery({
    queryKey: libraryClipsKey(userId, { ...filters, sort }),
    queryFn: ({ pageParam = 0 }) => fetchLibraryClips(session, { ...filters, sort }, pageParam),
    enabled: Boolean(session),
    refetchOnMount: (query) => query.state.isInvalidated,
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((n, p) => n + (p?.clips?.length || 0), 0);
      return (lastPage?.count ?? 0) > loaded ? loaded : undefined;
    },
  });
  const friendsOptionsQuery = useQuery({
    queryKey: ["library", "friendsOptions", userId],
    queryFn: () => fetchFriendsOptions(userId),
    enabled: Boolean(userId),
    placeholderData: [],
  });
  const { data: account } = useQuery({
    queryKey: ["profile", "account", userId],
    queryFn: () => loadAccountData(session, userId),
    enabled: Boolean(session && userId),
  });
  const uploadedGamesQuery = useQuery({
    queryKey: ["library", "clips", "uploadedGames", userId],
    queryFn: () => fetchUploadedGames(session),
    enabled: Boolean(userId),
    refetchOnMount: (query) => query.state.isInvalidated,
    placeholderData: [],
  });
  const clips = useMemo(() => mergeOptions(...(clipsQuery.data?.pages || []).map((p) => p?.clips || [])), [clipsQuery.data]);
  const clipTotal = clipsQuery.data?.pages?.[0]?.count ?? clips.length;
  const friendsOptions = friendsOptionsQuery.data || [];
  const peopleOptions = account?.username
    ? [{ id: userId, label: account.username, you: true }, ...friendsOptions]
    : friendsOptions;
  const ownerFilterOptions = mergeOptions(matchOptions(peopleOptions, ownerInput), ownerOptions);
  const gameFilterOptions = mergeOptions(matchOptions(uploadedGamesQuery.data || [], draftGameInput), gameOptions);
  const loadingClips = clipsQuery.isInitialLoading;

  const userIds = useMemo(
    () => Array.from(new Set(
      [...clips, selectedClip].filter(Boolean).flatMap((clip) => [clip.owner_id, ...clip.tags.map((tag) => tag.user_id)]).filter(Boolean)
    )),
    [clips, selectedClip]
  );
  const usersQuery = useQuery({
    queryKey: ["library", "users", userIds.join(",")],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("users")
        .select("id, username, avatar_url")
        .in("id", userIds);
      if (error) {
        throw error;
      }
      return data || [];
    },
    enabled: userIds.length > 0,
    placeholderData: (previous) => previous ?? [],
    refetchOnMount: "always",
  });
  const userMap = useMemo(
    () => Object.fromEntries((usersQuery.data || []).map((user) => [user.id, user])),
    [usersQuery.data]
  );

  const queryClient = useQueryClient();

  function canManageClip(clip) {
    return Boolean(clip.blob_name) && clip.owner_id === userId;
  }

  function getDownloadHandler(clip) {
    if (!clip.blob_name || (clip.visibility !== "public" && clip.owner_id !== userId)) return undefined;
    return () => downloadClip(session, clip, onDownloadQueueEvent);
  }

  function updateClip(clipId, change) {
    const apply = (clip) => (clip?.id === clipId ? { ...clip, ...change(clip) } : clip);
    setSelectedClip(apply);
    queryClient.setQueriesData({ queryKey: ["library", "clips", "feed"] }, (feed) => feed && {
      ...feed,
      pages: feed.pages.map((page) => ({ ...page, clips: page.clips.map(apply) })),
    });
  }

  async function countView(clip) {
    if (clip.owner_id === userId) return;

    try {
      const { data, error } = await recordClipView(session, clip.id);
      if (error) {
        throw new Error(error);
      }
      if (!data.counted) return;
    } catch (error) {
      console.error("Failed to record the view:", error);
      return;
    }

    updateClip(clip.id, (current) => ({ views: (current.views ?? 0) + 1 }));
  }

  function moveSelectedClip(direction) {
    if (!filteredClips.length) return;

    setSelectedClip((currentClip) => {
      if (!currentClip) {
        return direction > 0 ? filteredClips[0] : filteredClips[filteredClips.length - 1];
      }

      const currentIndex = filteredClips.findIndex((item) => item.id === currentClip.id);
      if (currentIndex < 0) {
        return direction > 0 ? filteredClips[0] : filteredClips[filteredClips.length - 1];
      }

      const nextIndex = Math.max(0, Math.min(filteredClips.length - 1, currentIndex + direction));
      return filteredClips[nextIndex];
    });
  }

  const filteredClips = clips;

  useEffect(() => {
    function onKeyDown(e) {
      if (isTextEntryActive(e)) return;

      if (editingClip || clipToDelete) return;

      if (e.code === "Escape") {
        setSelectedClip(null);
        return;
      }

      if (selectedClip?.blob_name) return;

      if (e.code === "ArrowUp") {
        e.preventDefault();
        moveSelectedClip(-1);
      }

      if (e.code === "ArrowDown") {
        e.preventDefault();
        moveSelectedClip(1);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredClips, selectedClip, editingClip, clipToDelete]);

  useEffect(() => {
    if (!loadingSession && !session) {
      navigate("/login", { replace: true });
    }
  }, [loadingSession, navigate, session]);

  useEffect(() => {
    const clipId = searchParams.get("clip");
    if (!clipId || !session) return;

    const openAt = searchParams.get("t");
    const openComment = searchParams.get("comment");
    setFailedClipId(null);
    setSearchParams((params) => {
      params.delete("clip");
      params.delete("t");
      params.delete("comment");
      return params;
    }, { replace: true });
    fetchLibraryClips(session, { clipId })
      .then(({ clips: linked }) => {
        const clip = linked.find((item) => item.id === clipId);
        if (!clip) return;
        if (openComment) setShowComments(true);
        setSelectedClip({ ...clip, openAt: openAt && Number(openAt), openComment });
      })
      .catch((error) => {
        console.error("Failed to open the linked clip:", error);
        setFailedClipId(clipId);
      });
  }, [searchParams, session]);

  function applyFilters() {
    setFilters({
      title: draftTitle.trim(),
      game: draftGame,
      tags: draftTags,
      owner: draftOwner,
      privateOnly: draftPrivateOnly,
    });
  }

  useEffect(() => {
    const timer = setTimeout(applyFilters, 300);
    return () => clearTimeout(timer);
  }, [draftTitle, draftGame, draftTags, draftOwner, draftPrivateOnly]);

  function clearFilters() {
    setDraftTitle("");
    setDraftGame(null);
    setDraftGameInput("");
    setDraftTags([]);
    setDraftOwner(null);
    setOwnerInput("");
    setDraftPrivateOnly(false);
    setFilters({ title: "", game: null, tags: [], owner: null, privateOnly: false });
  }


  const containerRef = useRef(null);
  const [itemsPerRow, setItemsPerRow] = useState(1);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const updateItemsPerRow = () => {
      const containerWidth = element.getBoundingClientRect().width;
      const nextItemsPerRow = Math.max(
        1,
        Math.floor((containerWidth + GRID_GAP) / (MIN_CARD_WIDTH + GRID_GAP))
      );
      setItemsPerRow(nextItemsPerRow);
    };

    updateItemsPerRow();
    const observer = new ResizeObserver(updateItemsPerRow);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fillerCount = useMemo(() => {
    if (loadingClips || filteredClips.length === 0) return 0;

    const remainder = filteredClips.length % itemsPerRow;
    return remainder === 0 ? 0 : itemsPerRow - remainder;
  }, [filteredClips.length, itemsPerRow, loadingClips]);


  if (loadingSession || !session) {
    return (
      <CircularProgress/>
    )
  }

  return (
    <OverlayScrollbarsComponent
      className="library"
      defer
      options={{ scrollbars: { autoHide: 'scroll', theme: 'os-theme-dark' } }}
    >
      <PageHero
        title="Library"
        count={clipTotal}
        onRefresh={() => {
          clipsQuery.refetch();
          uploadedGamesQuery.refetch();
        }}
      >
        <label className="library-sort">
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="">Newest</option>
            <option value="reactions">Most reactions</option>
            <option value="comments">Most comments</option>
            <option value="views">Most views</option>
          </select>
        </label>
      </PageHero>

      <FilterPanel
        label="Search clips"
        onClear={clearFilters}
        footer={
          <FormControlLabel
            control={<Checkbox checked={draftPrivateOnly} onChange={(e) => setDraftPrivateOnly(e.target.checked)} />}
            label="Private clips only"
          />
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="search-title">Clip title</label>
          <TextField
            fullWidth
            id="search-title"
            placeholder="Search by title"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyFilters();
              }
            }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon className="field-icon" />
                </InputAdornment>
              ),
            }}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="search-game">Game</label>
          <AutoComplete
            id="search-game"
            options={gameFilterOptions}
            filterOptions={(options) => options}
            freeSolo
            value={draftGame}
            inputValue={draftGameInput}
            onInputChange={(_e, newInputValue) => setDraftGameInput(newInputValue)}
            onChange={(_e, newValue) => {
              setDraftGame(newValue);
              setDraftGameInput(newValue?.label ?? "");
            }}
            renderOption={(props, opt) => (
              <li {...props} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {opt.image && (
                  <img
                    src={opt.image}
                    alt={opt.label}
                    style={{ width: 32, height: 45, objectFit: "cover", borderRadius: 2 }}
                  />
                )}
                <span>{opt.label}</span>
              </li>
            )}
            renderInput={(params) => (
              <SearchField
                {...params}
                loading={loadingGames}
                fullWidth
                placeholder="Search game"
              />
            )}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="search-owner">Owner</label>
          <AutoComplete
            id="search-owner"
            options={ownerFilterOptions}
            filterOptions={(options) => options}
            isOptionEqualToValue={(option, value) => option.id === value.id}
            value={draftOwner}
            inputValue={ownerInput}
            onInputChange={(_e, newInputValue) => setOwnerInput(newInputValue)}
            onChange={(_e, newValue) => {
              setDraftOwner(newValue);
              setOwnerInput(newValue?.label ?? "");
            }}
            renderOption={({ key, ...optionProps }, option) => (
              <li key={key} {...optionProps}>
                {option.label}
                {option.you && <span className="you-pill">YOU</span>}
              </li>
            )}
            renderInput={(params) => (
              <SearchField
                {...params}
                loading={loadingOwners}
                fullWidth
                placeholder="Search owner"
              />
            )}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="search-tags">Tags</label>
          <TagsAutoComplete
            options={peopleOptions}
            value={draftTags}
            onChange={(_e, newValue) => setDraftTags(newValue)}
            freeSolo
            renderInput={(params) => (
              <TextField
                {...params}
                fullWidth
                placeholder="People in the clip"
              />
            )}
          />
        </div>
      </FilterPanel>

      {clipsQuery.isError && (
        <p className="library-error" role="alert">{String(clipsQuery.error?.message ?? clipsQuery.error)}</p>
      )}
      {failedClipId && (
        <p className="library-error" role="alert">
          Couldn't open the clip.{" "}
          <Button size="small" onClick={() => setSearchParams({ clip: failedClipId }, { replace: true })}>Try again</Button>
        </p>
      )}

      <div className="clip-grid library-clip-grid" ref={containerRef}>
        {loadingClips
          ? Array.from({ length: INITIAL_SKELETON_COUNT }).map((_, index) => (
              <ClipCardSkeleton key={`clip-skeleton-${index}`} />
            ))
          : filteredClips.map((clip) => (
              <ClipCard
                key={clip.id}
                clip={clip}
                userMap={userMap}
                onSelect={setSelectedClip}
                onContextMenu={(clip, position) => setContextMenu({ clip, position })}
              />
            ))}
          {Array.from({ length: fillerCount }).map((_, i) => (
            <div key={`filler-${i}`} className="clip-card filler" />
          ))}
      </div>

      {clipsQuery.hasNextPage && (
        <div className="library-load-more">
          <Button
            variant="outlined"
            onClick={() => clipsQuery.fetchNextPage()}
            disabled={clipsQuery.isFetchingNextPage}
          >
            {clipsQuery.isFetchingNextPage ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}

      {selectedClip && (
        <VideoPreview
          key={selectedClip.blob_name || selectedClip.youtube_video_id || selectedClip.id}
          clip={selectedClip}
          owner={userMap[selectedClip.owner_id]}
          isFriend={selectedClip.visibility === "friends" || friendsOptions.some((friend) => friend.id === selectedClip.owner_id)}
          showComments={showComments}
          onToggleComments={() => setShowComments((shown) => !shown)}
          onClipChange={(changes) => updateClip(selectedClip.id, () => changes)}
          onClose={() => setSelectedClip(null)}
          onPrevClip={() => moveSelectedClip(-1)}
          onNextClip={() => moveSelectedClip(1)}
          onWatched={() => countView(selectedClip)}
          onOpenMenu={getDownloadHandler(selectedClip) ? (position) => setContextMenu({ clip: selectedClip, position }) : undefined}
        />
      )}

      {contextMenu && (
        <ClipContextMenu
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
          onOpen={selectedClip ? undefined : () => setSelectedClip(contextMenu.clip)}
          shareUrl={contextMenu.clip.blob_name && contextMenu.clip.visibility === "public" ? getClipShareUrl(contextMenu.clip.id) : undefined}
          onDownload={getDownloadHandler(contextMenu.clip)}
          onEdit={canManageClip(contextMenu.clip) ? () => setEditingClip(contextMenu.clip) : undefined}
          onDelete={canManageClip(contextMenu.clip) ? () => setClipToDelete(contextMenu.clip) : undefined}
        />
      )}

      {editingClip && (
        <EditClipDialog
          clip={editingClip}
          userMap={userMap}
          friendsOptions={friendsOptions}
          onClose={() => setEditingClip(null)}
          onSaved={(updatedClip) => {
            setEditingClip(null);
            setSelectedClip((current) => (current?.id === updatedClip.id ? updatedClip : current));
            queryClient.invalidateQueries({ queryKey: ["library", "clips"] });
          }}
        />
      )}

      {clipToDelete && (
        <DeleteClipDialog
          clip={clipToDelete}
          onClose={() => setClipToDelete(null)}
          onDeleted={() => {
            setClipToDelete(null);
            setSelectedClip((current) => (current?.id === clipToDelete.id ? null : current));
            queryClient.invalidateQueries({ queryKey: ["library", "clips"] });
          }}
        />
      )}
    </OverlayScrollbarsComponent>
  );
}

export function ClipCardSkeleton() {
  return (
    <div className="clip-card clip-card-skeleton" aria-hidden="true">
      <div className="skeleton-thumb" />
      <div className="skeleton-line skeleton-title" />
      <div className="skeleton-line skeleton-date" />
    </div>
  );
}

function AzureClipThumb({clip}) {
  const { session } = useAuthSession();
  const userId = session?.user?.id;
  const canFetch = Boolean(clip.thumbnail_blob_name && userId && session?.access_token);
  const thumbUrlQuery = useQuery({
    queryKey: ["library", "clipThumb", userId, clip.thumbnail_blob_name],
    queryFn: async () => {
      const apiBase = (import.meta.env.VITE_DATABASE_URL || "https://clipx.bideshi.tech").replace(/\/+$/, "");
      const res = await fetch(`${apiBase}/api/clips/stream?name=${encodeURIComponent(clip.thumbnail_blob_name)}&container=clip-thumbnails`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const json = await res.json().catch(() => null);
      const url = json?.data?.url;
      if (!res.ok || !url) {
        throw new Error(`Failed to load thumbnail (${res.status})`);
      }
      return url;
    },
    enabled: canFetch,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  if (thumbUrlQuery.data) {
    return <img src={thumbUrlQuery.data} alt="thumb" className="clip-thumb" />;
  }
  if (thumbUrlQuery.isError || !clip.thumbnail_blob_name) {
    return <img src={fallBackThumb} alt="thumb" className="clip-thumb" />;
  }
  return <div className="clip-thumb skeleton-thumb" />;
}


export function ClipCard({clip, userMap, onSelect, onContextMenu}) {
  const clipDate = new Date(clip.created_at).toLocaleString( undefined, { dateStyle: 'long', timeStyle: 'short' });
  const isAzure = Boolean(clip.blob_name);
  const game = clip.game_id != null ? GAME_BY_ID.get(clip.game_id) : null;
  const owner = userMap[clip.owner_id];
  const tagged = clip.tags
    .map((tag) => (tag.user_id ? userMap[tag.user_id] : { username: tag.label }))
    .filter(Boolean);
  const shared = clip.visibility !== "private";
  const reactions = shared && clip.reactions > 0 ? clip.reactions : 0;
  const comments = shared && clip.comments > 0 ? clip.comments : 0;

  return (
    <div
      className="clip-card"
      onClick={() => onSelect(clip)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(clip, { x: e.clientX, y: e.clientY });
      }}
    >
      <div className="clip-thumb-wrap">
        {isAzure ? (
          <AzureClipThumb clip={clip} />
        ) : (
          <img src={`https://img.youtube.com/vi/${clip.youtube_video_id}/mqdefault.jpg`} alt="thumb" className="clip-thumb" />
        )}
        {clip.visibility === "private" && (
          <div className="clip-private-badge" title="Private — only you can see this clip">
            <LockOutlinedIcon />
            <span>Private</span>
          </div>
        )}
        {clip.visibility !== "private" && clip.views > 0 && (
          <div className="clip-views-badge" title={formatViews(clip.views)}>
            <VisibilityOutlinedIcon />
            <span>{formatCount(clip.views)}</span>
          </div>
        )}
        <button
          type="button"
          className="clip-card-action"
          aria-label="Clip options"
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            onContextMenu(clip, { x: rect.left, y: rect.bottom });
          }}
        >
          <MoreVertIcon />
        </button>
      </div>
      <div className="clip-name" title={clip.title}>{clip.title}</div>
      <div className="clip-meta">
        {owner && (
          <>
            <span className="clip-owner" title={`Owner: ${owner.username}`}>
              <UserAvatar user={owner} className="clip-owner-avatar" />
              <span className="clip-owner-name">{owner.username?.split(" ")[0]}</span>
            </span>
            <span>·</span>
          </>
        )}
        {game && (
          <>
            <span className="clip-game" title={game.name}>{game.name}</span>
            <span>·</span>
          </>
        )}
        <span title={clipDate}>{formatDate(clip.created_at)}</span>
      </div>
      {(tagged.length > 0 || reactions > 0 || comments > 0) && (
        <div className="clip-tagged">
          {tagged.length > 0 && (
            <div className="clip-tag-people" title={`Tagged: ${tagged.map((user) => user.username).join(", ")}`}>
              <div className="clip-tag-stack">
                {tagged.slice(0, MAX_TAG_AVATARS).map((user, index) => (
                  <UserAvatar key={index} user={user} className="clip-tag-avatar" />
                ))}
                {tagged.length > MAX_TAG_AVATARS && (
                  <div className="clip-tag-avatar clip-tag-more">+{tagged.length - MAX_TAG_AVATARS}</div>
                )}
              </div>
              <TagNames names={tagged.map((user) => user.username)} />
            </div>
          )}
          {reactions > 0 && (
            <span
              className={`clip-card-total clip-card-reactions${clip.my_reactions?.length ? " mine" : ""}`}
              title={`${reactions} reaction${reactions === 1 ? "" : "s"}`}
            >
              <span>{getTopReactions(clip.reaction_counts).slice(0, 2).map(({ emoji }) => emoji).join("")}</span>
              {formatCount(reactions)}
            </span>
          )}
          {comments > 0 && (
            <span className="clip-card-total" title={`${comments} comment${comments === 1 ? "" : "s"}`}>
              <ChatBubbleOutlineIcon />
              {formatCount(comments)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

let measureContext = null;

function fitTagNames(names, element) {
  const style = getComputedStyle(element);
  measureContext ??= document.createElement("canvas").getContext("2d");
  measureContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return countFittingNames(
    names,
    element.getBoundingClientRect().width,
    (text) => measureContext.measureText(text).width,
    parseFloat(style.columnGap) || 0
  );
}

function TagNames({names}) {
  const ref = useRef(null);
  const [shown, setShown] = useState(names.length);
  const label = names.join(", ");

  useLayoutEffect(() => {
    const element = ref.current;
    const fit = () => setShown(fitTagNames(names, element));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [label]);

  const hidden = names.length - shown;
  return (
    <div className="clip-tag-label" ref={ref}>
      <span className="clip-tag-names">{names.slice(0, shown).join(", ")}</span>
      {hidden > 0 && <span>+{hidden}</span>}
    </div>
  );
}

function SeenBy({clipId}) {
  const { session } = useAuthSession();
  const [anchor, setAnchor] = useState(null);
  const { data: viewers } = useQuery({
    queryKey: ["library", "clipViewers", clipId],
    queryFn: async () => {
      const { data, error } = await listClipViewers(session, clipId);
      if (error) {
        throw new Error(error);
      }
      return data;
    },
    enabled: Boolean(session),
    refetchOnMount: "always",
  });

  if (!viewers?.length) return null;

  return (
    <>
      <button type="button" className="clip-seen-by" aria-haspopup="dialog" onClick={(e) => setAnchor(e.currentTarget)}>
        <span className="clip-tag-stack">
          {viewers.slice(0, MAX_TAG_AVATARS).map(({ user }) => (
            <UserAvatar key={user.id} user={user} className="clip-tag-avatar" />
          ))}
        </span>
        Seen by {viewers.length} friend{viewers.length === 1 ? "" : "s"}
      </button>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "top", horizontal: "left" }}
        transformOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ paper: { className: "clip-seen-panel", "aria-label": "Seen by", role: "dialog" } }}
        data-disable-global-hotkeys
      >
        <ul className="clip-seen-list">
          {viewers.map(({ user, views, last_viewed_at }) => (
            <li key={user.id}>
              <UserAvatar user={user} className="clip-seen-avatar" />
              <span className="clip-seen-name">{user.username}</span>
              <span className="clip-seen-detail">{formatViews(views)} · {formatDate(last_viewed_at)}</span>
            </li>
          ))}
        </ul>
      </Popover>
    </>
  );
}

function EditClipDialog({clip, userMap, friendsOptions, onClose, onSaved}) {
  const [title, setTitle] = useState(clip.title || "");
  const [game, setGame] = useState(
    clip.game_id != null ? { id: clip.game_id, label: GAME_BY_ID.get(clip.game_id)?.name ?? "" } : null
  );
  const [tags, setTags] = useState(
    clip.tags.map((tag) => (tag.user_id ? { id: tag.user_id, label: userMap[tag.user_id]?.username ?? "" } : tag.label))
  );
  const [visibility, setVisibility] = useState(clip.visibility || "public");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEscapeKey(onClose, !saving);
  const backdropProps = useBackdropClose(onClose, !saving);

  useEffect(() => {
    setTags((current) =>
      current.map((tag) => (tag?.id && !tag.label && userMap[tag.id] ? { ...tag, label: userMap[tag.id].username } : tag))
    );
  }, [userMap]);

  useEffect(() => {
    if (clip.game_id == null || GAME_BY_ID.has(clip.game_id)) return;

    async function getGameLabel() {
      try {
        const response = await window?.clipx?.getGameData(clip.game_id);
        if (response?.label) {
          setGame((current) => (current?.id === clip.game_id ? { ...current, label: response.label } : current));
        }
      } catch (error) {
        console.error("Error fetching game data:", error);
      }
    }
    getGameLabel();
  }, [clip.game_id]);

  async function handleSave() {
    const tagsError = getClipTagsError(tags);
    if (tagsError) {
      setError(tagsError);
      return;
    }

    setSaving(true);
    setError("");
    try {
      const { data, error } = await supabase.rpc("update_clip_with_tags", {
        clip_id: clip.id,
        title,
        visibility,
        game_id: game?.id ?? null,
        user_ids: tags.filter((tag) => tag?.id).map((tag) => tag.id),
        labels: tags.filter((tag) => typeof tag === "string").map((tag) => tag.trim()),
      });
      if (error) {
        throw error;
      }
      onSaved({ ...clip, title: title.trim(), visibility, game_id: game?.id ?? null, tags: data });
    } catch (err) {
      console.error("Failed to update clip:", err);
      setError(err.message || "Failed to save clip.");
      setSaving(false);
    }
  }

  return (
    <div className="delete-modal library-clip-modal" {...backdropProps}>
      <div className="delete-modal-content library-edit-modal">
        <div className="delete-modal-message library-edit-title">Edit clip</div>
        <ClipDetailsFields
          title={title}
          onTitleChange={setTitle}
          game={game}
          onGameChange={setGame}
          tags={tags}
          onTagsChange={setTags}
          visibility={visibility}
          onVisibilityChange={setVisibility}
          friendsOptions={friendsOptions}
        />
        {error && (
          <p className="auth-error" style={{ margin: "8px 0 0", textAlign: "center" }}>{error}</p>
        )}
        <div style={{ display: "flex", marginLeft: "auto", marginRight: "auto", marginTop: "20px", width: "fit-content", gap: "12px" }}>
          <button className="cancel-button" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="rename-button" onClick={handleSave} disabled={saving || !title.trim()}>
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

function DeleteClipDialog({clip, onClose, onDeleted}) {
  const { session } = useAuthSession();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");

  useEscapeKey(onClose, !deleting);
  const backdropProps = useBackdropClose(onClose, !deleting);

  async function handleDelete() {
    setDeleting(true);
    setError("");
    try {
      const { error } = await deleteClip(session, clip.id);
      if (error) {
        throw new Error(error);
      }
      window.clipx?.removeClipUpload?.(clip.id)
        .catch((uploadError) => console.error("Failed to unmark the uploaded clip:", uploadError));
      onDeleted();
    } catch (err) {
      console.error("Failed to delete clip:", err);
      setError(err.message || "Failed to delete clip.");
      setDeleting(false);
    }
  }

  return (
    <div className="delete-modal library-clip-modal" {...backdropProps}>
      <div className="delete-modal-content">
        {deleting ? (
          <p>Deleting clip...</p>
        ) : (
          <>
            <div className="delete-modal-message">
              Are you sure you want to delete "{clip.title}"? This can't be undone.
            </div>
            {error && (
              <p className="auth-error" style={{ margin: "8px 0 0", textAlign: "center" }}>{error}</p>
            )}
            <div style={{ display: "flex", marginLeft: "auto", marginRight: "auto", marginTop: "20px", width: "fit-content", gap: "12px" }}>
              <button className="cancel-button" onClick={onClose}>Cancel</button>
              <button className="delete-button" onClick={handleDelete}>Delete</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Legacy Component.

export function VideoPreview({clip, owner, isFriend, showComments, onToggleComments, onClipChange, onClose, onPrevClip, onNextClip, onOpenMenu, onWatched}){
  const isAzure = Boolean(clip.blob_name);
  const [streamUrl, setStreamUrl] = useState(null);
  const [originalUrl, setOriginalUrl] = useState(null);
  const [gamesSrc, setGamesSrc] = useState(null);
  const { session } = useAuthSession();
  const userId = session?.user?.id;
  const playerRef = useRef(null);
  const [time, setTime] = useState(clip.openAt || 0);
  const [lockedOpen, setLockedOpen] = useState(false);

  const { volume, muted, setVolume, setMuted } = usePlayerPrefs();

  const isShared = clip.visibility !== "private";
  const commentsOff = clip.comment_access === "off";
  const hasComments = isAzure && isShared && (!commentsOff || clip.owner_id === userId);
  const seesComments = hasComments && canSeeComments(clip, userId, isFriend);
  const commentsOpen = hasComments && (seesComments ? showComments : lockedOpen);
  const commentsQuery = useClipComments(clip, userId, seesComments && Boolean(userId));
  const pins = seesComments && !commentsOff
    ? (commentsQuery.data || []).filter((comment) => comment.at_seconds != null).map((comment) => ({
        id: comment.id,
        at: comment.at_seconds,
        name: comment.user.username || "Someone",
        text: comment.body,
        active: isCommentActive(comment, time),
        avatar: <UserAvatar user={comment.user} className="video-pin-avatar" />,
        onClick: () => showMoment(comment.at_seconds),
      }))
    : [];

  function showMoment(at) {
    playerRef.current?.pause();
    playerRef.current?.seek(at);
  }

  useEffect(() => {
    if (clip.openAt) playerRef.current?.resumeAt(clip.openAt, false);
  }, []);

  useEffect(() => {
    if (!isAzure || !clip.blob_name || !session?.access_token) return;

    const controller = new AbortController();

    async function fetchStreamUrl() {
      try {
        const apiBase = (import.meta.env.VITE_DATABASE_URL || "https://clipx.bideshi.tech").replace(/\/+$/, "");
        const res = await fetch(`${apiBase}/api/clips/stream?name=${encodeURIComponent(clip.blob_name)}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
          signal: controller.signal,
        });
        const json = await res.json();
        if (json.data?.url) {
          setStreamUrl(json.data.url);
          setOriginalUrl(json.data.originalUrl || null);
        }
      } catch (err) {
        if (err?.name === "AbortError") return;
        console.error("Failed to get stream URL:", err);
      }
    }

    fetchStreamUrl();

    return () => controller.abort();
  }, [isAzure, clip.blob_name, session?.access_token]);

  useEffect(() => {
    async function getGameImage(){
      try {
        const response = await window?.clipx?.getGameData(clip.game_id);
        setGamesSrc(response || null);
      } catch (error) {
        console.error("Error fetching game data:", error);
      }
    }
    getGameImage();
  }, [clip.game_id]);

  useEffect(() => {
    if (gamesSrc && !gamesSrc.image) {
      console.warn("Game image is missing:", gamesSrc);
    }
  }, [gamesSrc]);

  const header = (
    <div className="video-title-row">
      <div className="video-title-owner">
        {owner && <UserAvatar user={owner} className="video-owner-avatar" />}
        <div className="video-title-text">
          <h2 className="video-title">{clip.title || "Untitled clip"}</h2>
          <div className="video-details">
            {owner?.username && <span className="video-owner-name">{owner.username}</span>}
            {gamesSrc?.label && (
              <span className="video-game-name">
                {gamesSrc.image && <img src={gamesSrc.image} alt="" />}
                {gamesSrc.label}
              </span>
            )}
            {clip.created_at && <span>{new Date(clip.created_at).toLocaleString()}</span>}
            <span>{VISIBILITY_LABELS[clip.visibility] || VISIBILITY_LABELS.public}</span>
          </div>
        </div>
      </div>
      <div className="video-title-actions">
        {onOpenMenu && (
          <button
            type="button"
            className="video-action-button"
            aria-label="Clip options"
            aria-haspopup="menu"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onOpenMenu({ x: rect.left, y: rect.bottom + 8 });
            }}
          >
            <MoreVertIcon />
          </button>
        )}
        <button type="button" className="video-action-button danger" aria-label="Close clip" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
    </div>
  );

  if (isAzure) {
    return (
      <>
        <div className="library-video-preview-overlay" onClick={onClose} />
        <div className={`library-video-preview${commentsOpen ? " with-comments" : ""}`}>
          {header}
          <div className="video-preview-body">
            <div className="video-preview-main">
              <div className="video-player-container">
                <VideoPlayer
                  ref={playerRef}
                  className="video-player-shell-fill"
                  src={streamUrl || undefined}
                  originalSrc={originalUrl || undefined}
                  volume={volume}
                  muted={muted}
                  header={
                    <>
                      {gamesSrc?.image && <img className="video-player-header-image" src={gamesSrc.image} alt="" />}
                      <div className="video-player-header-text">
                        <div className="video-player-header-title">{clip.title || "Untitled clip"}</div>
                        <div className="video-player-header-details">
                          {[gamesSrc?.label, clip.created_at && new Date(clip.created_at).toLocaleDateString(undefined, { dateStyle: "medium" })].filter(Boolean).join(" · ")}
                        </div>
                      </div>
                    </>
                  }
                  showSkipButtons
                  onPrevClip={onPrevClip}
                  onNextClip={onNextClip}
                  onVolumeChange={({ volume: v, muted: m }) => {
                    setVolume(v);
                    setMuted(m);
                  }}
                  pins={pins}
                  onTimeUpdate={setTime}
                  onWatched={onWatched}
                />
              </div>
              {isShared && (
                <div className="clip-social">
                  {userId && <ClipReactions clip={clip} userId={userId} onChange={onClipChange} />}
                  <span className="clip-social-spacer" />
                  {clip.views != null && (
                    <span className="video-views">
                      <VisibilityOutlinedIcon />
                      {formatViews(clip.views)}
                    </span>
                  )}
                  {clip.visibility === "friends" && clip.owner_id === userId && <SeenBy clipId={clip.id} />}
                  {hasComments && (
                    <button type="button" className="clip-comments-toggle" aria-expanded={commentsOpen} onClick={seesComments ? onToggleComments : () => setLockedOpen(!lockedOpen)}>
                      <ChatBubbleOutlineIcon />
                      {commentsOpen ? "Hide comments" : "Show comments"}
                    </button>
                  )}
                </div>
              )}
            </div>
            {commentsOpen && !seesComments && <LockedComments />}
            {seesComments && (
              <ClipComments
                clip={clip}
                userId={userId}
                query={commentsQuery}
                time={time}
                hidden={!commentsOpen}
                onChange={onClipChange}
                onPause={() => playerRef.current?.pause()}
                onSeek={showMoment}
              />
            )}
          </div>
        </div>
      </>
    );
  }

  const src = `https://www.youtube.com/embed/${clip.youtube_video_id}?rel=0&modestbranding=1&autoplay=1&vq=hd1080`;

  return (
    <>
      <div className="library-video-preview-overlay" onClick={onClose} />
      <div className="library-video-preview">
        {header}
        <div className="video-player-container" >
          <iframe
            className="library-iframe"
            style={{borderRadius: "8px"}}
            width="1600"
            height="900"
            src={src}
            title="YouTube video player"
            frameBorder="0"
            allow="encrypted-media; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        </div>
      </div>
    </>
  );
} 

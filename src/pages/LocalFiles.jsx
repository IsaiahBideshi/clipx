import "./localfiles.css";
import ClipGrid from "../components/ClipGrid.jsx";
import ClipEditor from "../components/ClipEditor.jsx";
import AdvancedEditor from "../components/AdvancedEditor.jsx";
import ClipContextMenu from "../components/ClipContextMenu.jsx";
import { FilterPanel, PageHero } from "../components/PageFilters.jsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import FolderOffIcon from "@mui/icons-material/FolderOff";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import SearchIcon from "@mui/icons-material/Search";
import { Autocomplete, Button, Checkbox, Divider, FormControlLabel, InputAdornment, MenuItem, Select, TextField } from "@mui/material";
import { isTextEntryActive } from "../lib/hotkeys.js";
import { useAuthSession } from "../lib/authSession.js";
import { findDeletedClipIds } from "../lib/clipsApi.js";
import { supabase } from "../lib/supabase.js";
import { fetchLocalOptions } from "../lib/localOptions.js";
import { useClippingState } from "../lib/clippingState.js";
import { compareClips, matchesClipFilter } from "../../electron/utils/clipFilters.js";

import { OverlayScrollbarsComponent } from "overlayscrollbars-react";
import "overlayscrollbars/overlayscrollbars.css";

const PAGE_SIZE = 60;
const TOP_INSERT_THRESHOLD = 120;
const LOAD_MORE_SCROLL_THRESHOLD = 700;
const LOCAL_CLIPS_STALE_MS = 5 * 60 * 1000;
const indexedRootPaths = new Set();
const SUMMARY_QUERY_KEY = ["localFiles", "clips", "summary"];
const DATE_SORTS = ["newest", "oldest"];
const SORT_GROUPS = [
  [{ value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" }],
  [{ value: "nameDesc", label: "Name ↓" }, { value: "nameAsc", label: "Name ↑" }],
  [{ value: "largest", label: "Size ↓" }, { value: "smallest", label: "Size ↑" }],
];

function countActiveFilters({ name, game, uploaded, tags }) {
  return [name, game, uploaded !== null, tags.length].filter(Boolean).length;
}

function localClipsQueryKey(rootPath, collection, filters, cursor = null) {
  const isDefault = !countActiveFilters(filters) && filters.sort === "newest";
  return ["localFiles", "clips", rootPath, collection, cursor || null, PAGE_SIZE, isDefault ? null : filters];
}

function getFreshCachedQueryData(queryClient, queryKey) {
  const queryState = queryClient.getQueryState(queryKey);
  const queryData = queryClient.getQueryData(queryKey);
  if (!queryState || !queryData || queryState.isInvalidated) {
    return null;
  }

  return Date.now() - queryState.dataUpdatedAt <= LOCAL_CLIPS_STALE_MS ? queryData : null;
}

function buildSavedClipsPath(rootPath) {
  if (!rootPath) return "";
  return `${rootPath.replace(/[\\/]+$/, "")}\\ClipX Videos`;
}

function mergeClipLists(currentClips, nextClips, sort) {
  const clipsByPath = new Map();
  for (const clip of currentClips) {
    clipsByPath.set(clip.path, clip);
  }
  for (const clip of nextClips) {
    clipsByPath.set(clip.path, clip);
  }
  return Array.from(clipsByPath.values()).sort((a, b) => compareClips(sort, a, b));
}

function findClipIndex(clips, target) {
  const savedIndex = clips.findIndex((item) => item.path === target.savedPath);
  if (savedIndex >= 0) return savedIndex;
  const index = clips.findIndex((item) => item.path === target.path);
  return index >= 0 ? index : clips.findIndex((item) => item.savedMetadata?.originalPath === target.path);
}

export default function LocalFiles({ onSaveQueueEvent, onUploadQueueEvent, uploadingPaths, savingPaths }) {
  const [rootPath, setRootPath] = useState("");
  const [folderPath, setFolderPath] = useState("");
  const [showSavedFiles, setShowSavedFiles] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [name, setName] = useState("");
  const [game, setGame] = useState(null);
  const [uploaded, setUploaded] = useState(null);
  const [tags, setTags] = useState([]);
  const [sort, setSort] = useState("newest");
  const [clips, setClips] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [hasMore, setHasMore] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [clip, setClip] = useState(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingPage, setLoadingPage] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [initialLoadComplete, setInitialLoadComplete] = useState(false);
  const [newClipPaths, setNewClipPaths] = useState([]);
  const [scrollElement, setScrollElement] = useState(null);
  const [deleteClipModalOpen, setDeleteClipModalOpen] = useState(false);
  const [isDeletingClip, setIsDeletingClip] = useState(false);
  const [error, setError] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [clipToDelete, setClipToDelete] = useState(null);
  const [screenToDelete, setScreenToDelete] = useState(null);
  const [keepScreen, setKeepScreen] = useState(null);
  const [deleteGroupSize, setDeleteGroupSize] = useState(1);
  const [clipToRename, setClipToRename] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [renameModalOpen, setRenameModalOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState("");
  const renameModalRef = useRef(null);
  const deleteModalRef = useRef(null);
  const overlayRef = useRef(null);
  const clipsRef = useRef([]);
  const clipRef = useRef(null);
  const cursorRef = useRef(null);
  const hasMoreRef = useRef(true);
  const loadingPageRef = useRef(false);
  const pendingResetRef = useRef(false);
  const requestVersionRef = useRef(0);
  const menuRequestRef = useRef(0);
  const scrollElementRef = useRef(null);
  const loadedViewRef = useRef(null);

  const collection = useMemo(() => (showSavedFiles ? "saved" : "source"), [showSavedFiles]);
  const filters = useMemo(
    () => ({ name, game, uploaded, tags: showSavedFiles ? tags : [], sort }),
    [name, game, uploaded, tags, showSavedFiles, sort]
  );
  const activeFilters = countActiveFilters(filters);
  const clippingState = useClippingState();
  const pendingClips = useMemo(() => {
    const toKey = (folder) => `${String(folder || "").replace(/[\\/]+/g, "\\").replace(/\\$/, "").toLowerCase()}\\`;
    return collection === "source" && rootPath && !activeFilters && sort === "newest"
      ? (clippingState?.pendingClips || []).filter((pending) => toKey(pending.clipsFolder).startsWith(toKey(rootPath)))
      : [];
  }, [activeFilters, clippingState?.pendingClips, collection, rootPath, sort]);
  const gridClips = useMemo(() => (pendingClips.length ? [...pendingClips, ...clips] : clips), [pendingClips, clips]);
  const { session } = useAuthSession();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const optionsQuery = useQuery({
    queryKey: ["localFiles", "options"],
    queryFn: fetchLocalOptions,
    staleTime: 10 * 60 * 1000,
  });
  const options = optionsQuery.data || null;
  const { data: summary } = useQuery({
    queryKey: [...SUMMARY_QUERY_KEY, rootPath, collection, filters],
    queryFn: () => window.clipx.getLocalClipSummary({ rootPath, collection, filters }),
    enabled: Boolean(rootPath),
    refetchOnMount: (query) => query.state.isInvalidated,
    placeholderData: keepPreviousData,
  });
  const gridLoading =
    loadingInitial ||
    (rootPath && clips.length === 0 && (!initialLoadComplete || loadingPage || indexing));

  useEffect(() => {
    const timer = setTimeout(() => setName(nameInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [nameInput]);

  useEffect(() => {
    if (!session) {
      return;
    }
    window.clipx.getClipUploadIds()
      .then((ids) => findDeletedClipIds(supabase, session, ids))
      .then((ids) => Promise.all(ids.map((id) => window.clipx.removeClipUpload(id))))
      .catch((error) => console.error("Failed to sync uploaded clips:", error));
  }, [session]);

  useEffect(() => {
    const savedPath = searchParams.get("saved");
    if (!savedPath) return;

    setSearchParams({}, { replace: true });
    setShowSavedFiles(true);
    window.clipx.getLocalClip(savedPath)
      .then((savedClip) => {
        setEditorOpen(false);
        setClip(savedClip);
      })
      .catch((error) => console.error("Failed to open the saved clip:", error));
  }, [searchParams]);

  async function openContextMenu(clip, position) {
    const request = ++menuRequestRef.current;
    let original = null;
    if (clip.collection === "saved") {
      try {
        original = await window.clipx.getOriginalClip(clip.path);
      } catch (error) {
        console.error("Failed to load the original clip:", error);
      }
    }
    if (request === menuRequestRef.current) {
      setContextMenu({ clip, position, original });
    }
  }

  function goToUpload(uploadId) {
    navigate(`/library?clip=${uploadId}`);
  }

  function clearFilters() {
    setNameInput("");
    setName("");
    setGame(null);
    setUploaded(null);
    setTags([]);
  }

  useEffect(() => {
    clipsRef.current = clips;
  }, [clips]);

  useEffect(() => {
    clipRef.current = clip;
    if (!clip) {
      setEditorOpen(false);
    }
  }, [clip]);

  useEffect(() => {
    if (clip?.isNew) {
      window.clipx?.markLocalClipSeen?.(clip.path)
        .catch((error) => console.error("Failed to mark the clip as seen:", error));
    }
  }, [clip?.path, clip?.isNew]);

  useEffect(() => {
    cursorRef.current = cursor;
  }, [cursor]);

  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  const updateScrollElement = useCallback(() => {
    const element =
      overlayRef.current?.osInstance?.()?.elements?.().viewport ||
      overlayRef.current?.getElement?.() ||
      null;

    if (element !== scrollElementRef.current) {
      scrollElementRef.current = element;
      setScrollElement(element);
    }
  }, []);

  const setOverlayRef = useCallback((node) => {
    overlayRef.current = node;
    updateScrollElement();
  }, [updateScrollElement]);

  useEffect(() => {
    if (!overlayRef.current) {
      return undefined;
    }

    updateScrollElement();
    const timeouts = [0, 100, 500].map((delay) => window.setTimeout(updateScrollElement, delay));
    return () => timeouts.forEach((timeout) => window.clearTimeout(timeout));
  }, [updateScrollElement]);

  useEffect(() => {
    scrollElementRef.current = scrollElement;
  }, [scrollElement]);

  const getScrollTop = useCallback(() => {
    return scrollElement?.scrollTop ?? overlayRef.current?.getElement?.()?.scrollTop ?? 0;
  }, [scrollElement]);

  const scrollToTop = useCallback(() => {
    const element = scrollElement || overlayRef.current?.getElement?.();
    element?.scrollTo?.({ top: 0, behavior: "smooth" });
  }, [scrollElement]);

  const applyClipsPage = useCallback((page, { reset = false } = {}) => {
    const pageClips = Array.isArray(page?.clips) ? page.clips : [];
    const nextCursor = page?.nextCursor || null;
    const nextHasMore = Boolean(page?.hasMore);

    setClips((currentClips) => (reset ? pageClips : mergeClipLists(currentClips, pageClips, sort)));
    cursorRef.current = nextCursor;
    hasMoreRef.current = nextHasMore;
    setCursor(nextCursor);
    setHasMore(nextHasMore);
    setLoadingInitial(false);
    setInitialLoadComplete(true);
    setLoadError(null);
  }, [sort]);

  const loadPage = useCallback(
    async ({ reset = false } = {}) => {
      if (!rootPath) {
        return null;
      }

      if (typeof window.clipx?.listLocalClips !== "function") {
        setLoadingInitial(false);
        return null;
      }

      if (loadingPageRef.current) {
        if (reset) {
          pendingResetRef.current = true;
        }
        return null;
      }

      if (!reset && !hasMoreRef.current) {
        return null;
      }

      const pageCursor = reset ? null : cursorRef.current;
      const pageQueryKey = localClipsQueryKey(rootPath, collection, filters, pageCursor);
      const cachedPage = getFreshCachedQueryData(queryClient, pageQueryKey);
      if (cachedPage) {
        applyClipsPage(cachedPage, { reset });
        return cachedPage;
      }

      const requestVersion = requestVersionRef.current;
      loadingPageRef.current = true;
      setLoadingPage(true);

      try {
        const page = await window.clipx.listLocalClips({
          rootPath,
          collection,
          filters,
          limit: PAGE_SIZE,
          cursor: pageCursor,
        });

        if (requestVersion !== requestVersionRef.current) {
          return null;
        }

        queryClient.setQueryData(pageQueryKey, page);
        applyClipsPage(page, { reset });
        return page;
      } catch (error) {
        console.error("Failed to load local clips:", error);
        if (requestVersion === requestVersionRef.current) {
          if (reset) {
            setClips([]);
            setLoadError("Something went wrong reading this folder.");
            setIndexing(false);
            setInitialLoadComplete(true);
          }
          setHasMore(false);
          setLoadingInitial(false);
        }
        return null;
      } finally {
        if (requestVersion === requestVersionRef.current) {
          loadingPageRef.current = false;
          setLoadingPage(false);

          if (pendingResetRef.current) {
            pendingResetRef.current = false;
            window.setTimeout(() => loadPage({ reset: true }), 0);
          }
        }
      }
    },
    [applyClipsPage, collection, filters, queryClient, rootPath]
  );

  const loadNextPage = useCallback(() => loadPage(), [loadPage]);

  const maybeLoadMoreFromScroll = useCallback(() => {
    const element = scrollElementRef.current || overlayRef.current?.getElement?.();
    if (!element || loadingPageRef.current || !hasMoreRef.current) {
      return;
    }

    const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distanceFromBottom <= LOAD_MORE_SCROLL_THRESHOLD) {
      loadNextPage();
    }
  }, [loadNextPage]);

  useEffect(() => {
    const element = scrollElement;
    if (!element) {
      return undefined;
    }

    let rafId = 0;
    const onScroll = () => {
      if (rafId) {
        return;
      }

      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        maybeLoadMoreFromScroll();
      });
    };

    element.addEventListener("scroll", onScroll, { passive: true });
    maybeLoadMoreFromScroll();

    return () => {
      element.removeEventListener("scroll", onScroll);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [maybeLoadMoreFromScroll, scrollElement]);

  useEffect(() => {
    maybeLoadMoreFromScroll();
  }, [clips.length, hasMore, maybeLoadMoreFromScroll]);

  useEffect(() => {
    if (optionsQuery.isError) {
      console.error("Failed to load local file options:", optionsQuery.error);
      setLoadingInitial(false);
      return;
    }

    if (!options) {
      if (optionsQuery.isSuccess) {
        setLoadingInitial(false);
      }
      return;
    }

    const nextRootPath = String(options?.clipsFolder || "").replace(/[\\/]+$/, "");
    setRootPath(nextRootPath);
    if (!nextRootPath) {
      setLoadingInitial(false);
    }
    setFolderPath(showSavedFiles ? buildSavedClipsPath(nextRootPath) : nextRootPath);
  }, [options, optionsQuery.isError, optionsQuery.isSuccess, showSavedFiles]);

  useEffect(() => {
    if (!rootPath) {
      setClips([]);
      setInitialLoadComplete(false);
      return;
    }

    let cancelled = false;
    requestVersionRef.current += 1;
    cursorRef.current = null;
    hasMoreRef.current = true;
    loadingPageRef.current = false;
    pendingResetRef.current = false;

    const view = JSON.stringify([rootPath, collection, refreshTick]);
    if (loadedViewRef.current === view) {
      setNewClipPaths([]);
      setLoadingPage(false);
      loadPage({ reset: true });
      return;
    }

    loadedViewRef.current = view;
    clipsRef.current = [];
    setInitialLoadComplete(false);
    const cachedFirstPage = indexedRootPaths.has(rootPath) ? getFreshCachedQueryData(queryClient, localClipsQueryKey(rootPath, collection, filters)) : null;
    if (cachedFirstPage) {
      applyClipsPage(cachedFirstPage, { reset: true });
      setLoadingPage(false);
      setIndexing(false);
      setNewClipPaths([]);
      return;
    }

    setClips([]);
    setCursor(null);
    setHasMore(true);
    setLoadingInitial(true);
    setLoadingPage(false);
    setIndexing(true);
    setNewClipPaths([]);

    async function startIndexAndLoad() {
      try {
        if (typeof window.clipx?.refreshLocalClipIndex === "function") {
          await window.clipx.refreshLocalClipIndex({ rootPath });
          indexedRootPaths.add(rootPath);
        }
      } catch (error) {
        console.error("Failed to refresh local clip index:", error);
        setIndexing(false);
      }

      if (!cancelled) {
        await loadPage({ reset: true });
      }
    }

    startIndexAndLoad();
    return () => {
      cancelled = true;
    };
  }, [applyClipsPage, collection, filters, loadPage, queryClient, refreshTick, rootPath]);

  useEffect(() => {
    if (typeof window.clipx?.onLocalClipIndexChanged !== "function" || !rootPath) {
      return undefined;
    }

    return window.clipx.onLocalClipIndexChanged((event) => {
      if (!event || event.rootPath !== rootPath) {
        return;
      }

      if (event.type === "indexing-status") {
        setIndexing(Boolean(event.indexing));
        if (!event.indexing) {
          queryClient.invalidateQueries({ queryKey: ["localFiles", "clips", rootPath, collection] });
          queryClient.invalidateQueries({ queryKey: SUMMARY_QUERY_KEY });
          loadPage({ reset: true });
        }
        return;
      }

      if (event.collection !== collection && !(collection === "source" && event.collection === "saved")) {
        return;
      }

      if (event.type === "removed" && event.clip?.path) {
        setClips((currentClips) => currentClips.filter((item) => item.path !== event.clip.path));
        setNewClipPaths((paths) => paths.filter((item) => item !== event.clip.path));
        return;
      }

      if ((event.type === "added" || event.type === "updated") && event.clip?.path) {
        setClip((current) => (current?.path === event.clip.path && current.id !== event.clip.id ? { ...event.clip, reloadKey: event.clip.id } : current));
        if (!matchesClipFilter(event.clip, filters)) {
          setClips((currentClips) => currentClips.filter((item) => item.path !== event.clip.path));
          return;
        }

        const clipAlreadyLoaded = clipsRef.current.some((item) => item.path === event.clip.path);
        if (clipAlreadyLoaded || sort !== "newest" || getScrollTop() < TOP_INSERT_THRESHOLD) {
          setClips((currentClips) => mergeClipLists(currentClips, [event.clip], sort));
        } else {
          setNewClipPaths((paths) => (paths.includes(event.clip.path) ? paths : [...paths, event.clip.path]));
        }
      }
    });
  }, [collection, filters, getScrollTop, loadPage, queryClient, rootPath, sort]);

  useEffect(() => {
    if (typeof window.clipx?.onOptionsChanged !== "function") {
      return undefined;
    }

    return window.clipx.onOptionsChanged((event) => {
      if (!event || typeof event.clipsFolder !== "string") {
        return;
      }

      queryClient.refetchQueries({ queryKey: ["localFiles", "options"] });
    });
  }, [queryClient]);

  const refreshFiles = () => {
    setClip(null);
    queryClient.invalidateQueries({ queryKey: ["localFiles", "clips", rootPath, collection] });
    setRefreshTick((tick) => tick + 1);
  };

  const updateOptions = async (changes) => {
    try {
      const nextOptions = { ...(await fetchLocalOptions()), ...changes };
      await window.clipx.saveOptions(nextOptions);
      queryClient.setQueryData(["localFiles", "options"], nextOptions);
    } catch (error) {
      console.error("Failed to save options:", error);
      setError("Failed to save your settings. Please try again.");
    }
  };

  const chooseFolder = async () => {
    const clipsFolder = await window.clipx.pickFolder();
    if (clipsFolder) {
      await updateOptions({ clipsFolder });
    }
  };

  const showNewClips = () => {
    setNewClipPaths([]);
    scrollToTop();
    loadPage({ reset: true });
  };

  const moveSelectedClip = useCallback(
    async (direction) => {
      const loadedClips = clipsRef.current;
      if (!loadedClips.length) {
        const page = hasMoreRef.current ? await loadNextPage() : null;
        const freshClips = Array.isArray(page?.clips) ? page.clips : clipsRef.current;
        if (freshClips.length) {
          setClip(direction > 0 ? freshClips[0] : freshClips[freshClips.length - 1]);
        }
        return;
      }

      const currentClip = clipRef.current;
      if (!currentClip) {
        setClip(direction > 0 ? loadedClips[0] : loadedClips[loadedClips.length - 1]);
        return;
      }

      const currentIndex = findClipIndex(loadedClips, currentClip);
      if (currentIndex < 0) {
        setClip(direction > 0 ? loadedClips[0] : loadedClips[loadedClips.length - 1]);
        return;
      }

      const nextIndex = currentIndex + direction;
      if (nextIndex >= loadedClips.length && direction > 0 && hasMoreRef.current) {
        const page = await loadNextPage();
        const nextClip = page?.clips?.[0];
        if (nextClip) {
          setClip(nextClip);
        }
        return;
      }

      const clampedIndex = Math.max(0, Math.min(loadedClips.length - 1, nextIndex));
      setClip(loadedClips[clampedIndex]);
    },
    [loadNextPage]
  );

  useEffect(() => {
    function onKeyDown(e) {
      if (isTextEntryActive(e)) return;

      if (e.code === "Escape") {
        if (editorOpen) {
          setEditorOpen(false);
          return;
        }
        setClip(null);
        setDeleteClipModalOpen(false);
        return;
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editorOpen]);

  useEffect(() => {
    if (!deleteClipModalOpen || !clipToDelete?.path) {
      setDeleteGroupSize(1);
      return undefined;
    }

    let cancelled = false;
    window.clipx?.getClipGroup?.(clipToDelete.path)
      .then((group) => {
        if (!cancelled) {
          setDeleteGroupSize(group?.files.length || 1);
        }
      })
      .catch((error) => console.error("Failed to load the clip's screens:", error));

    return () => {
      cancelled = true;
    };
  }, [deleteClipModalOpen, clipToDelete]);

  function openDeleteModal(targetClip, screenView = null, keep = null) {
    setClipToDelete(targetClip);
    setScreenToDelete(screenView);
    setKeepScreen(keep);
    setDeleteClipModalOpen(true);
  }

  async function deleteSelected(deleteAll) {
    setIsDeletingClip(true);
    const closesOpenClip = !keepScreen && clip?.path === clipToDelete.path && (deleteAll || !screenToDelete);
    const deletedIndex = findClipIndex(clipsRef.current, clipToDelete);
    const original = closesOpenClip && clipToDelete.collection === "saved"
      ? await window.clipx.getOriginalClip(clipToDelete.path).catch(() => null)
      : null;
    try {
      if (keepScreen) {
        const kept = await window.clipx.keepClipScreen(clipToDelete.path, keepScreen.screen);
        if (kept) {
          setClip((current) => (current?.path === clipToDelete.path ? { ...current, ...kept } : current));
        }
      } else if (deleteAll) {
        await window.clipx.deleteClipGroup(clipToDelete.path);
      } else {
        await window.clipx.deleteClip(screenToDelete?.path || clipToDelete.path);
      }
      queryClient.invalidateQueries({ queryKey: ["localFiles", "clips", rootPath, collection] });
      if (closesOpenClip) {
        const remainingClips = clipsRef.current.filter((item) => item.path !== clipToDelete.path);
        setClip(original || remainingClips[Math.max(0, Math.min(deletedIndex, remainingClips.length - 1))] || null);
      }
      setClipToDelete(null);
    } catch (error) {
      setError(`${error.message}`);
      console.error("Failed to delete clip:", error);
    }
    setScreenToDelete(null);
    setKeepScreen(null);
    setIsDeletingClip(false);
    setDeleteClipModalOpen(false);
  }

  useEffect(() => {
    function handleClickOutside(event) {
      if (deleteModalRef.current && !deleteModalRef.current.contains(event.target)) {
        setDeleteClipModalOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [deleteClipModalOpen]);

  
  function getEditableClipName(fileName) {
    const name = String(fileName || "");
    return name.replace(/\.(mp4|webm|mov)$/i, "");
  }

  function openRenameModal(targetClip) {
    setClipToRename(targetClip);
    setRenameModalOpen(true);
    setRenameValue(getEditableClipName(targetClip.name || ""));
    setRenameError("");
  }

  function handleRenameClip() {
    if (!renameValue.trim()) {
      return;
    }
    const newName = renameValue.trim();
    if (!window.clipx?.renameClip) {
      console.error("window.clipx.renameClip is not available (preload not wired?)");
      return;
    }

    if (newName === clipToRename?.name) {
      setRenameModalOpen(false);
      return;
    }

    const invalidChars = /[<>:"/\\|?*\x00-\x1F]/;
    if (invalidChars.test(newName)) {
      setRenameModalOpen(false);
      setError("Invalid characters in filename. Please avoid using: < > : \" / \\ | ? *");
      return;
    }

    const promise = window.clipx.renameClip(clipToRename?.path, newName)
      .then((result) => {
        if (result?.ok === false) {
          console.error("Failed to rename clip:", result);
          setRenameError(result.message || "Failed to rename clip.");
          return;
        }
        setClip((current) => (current?.path === clipToRename.path ? { ...current, path: result.path, name: result.name, thumbnailPath: null, renamedFrom: current.path } : current));
        setRenameModalOpen(false);
        setRenameError("");
      })
      .catch((error) => {
        console.error("Failed to rename clip:", error);
        setRenameError(
          error?.message?.replace(/^(rename-clip|Failed to rename clip):\s*/g, "") ||
          "Unknown error."
        );
      });
  }

  return (
    <OverlayScrollbarsComponent
      ref={setOverlayRef}
      className="local-files-page"
      defer
      options={{ scrollbars: { autoHide: "scroll", theme: "os-theme-dark" } }}
    >
      {(rootPath || loadingInitial) && (
        <PageHero
          title="Local Files"
          count={summary?.count}
          subtitle={folderPath && (
            <button type="button" className="local-files-path" title="Change clips folder" onClick={chooseFolder}>
              <FolderOutlinedIcon />
              <span>{folderPath}</span>
            </button>
          )}
          onRefresh={refreshFiles}
          filtersOpen={filtersOpen}
          onToggleFilters={() => setFiltersOpen((open) => !open)}
          activeFilters={activeFilters}
        >
          <div className="local-files-view" role="group" aria-label="Clips to show">
            <button type="button" aria-pressed={!showSavedFiles} onClick={() => setShowSavedFiles(false)}>All clips</button>
            <button type="button" aria-pressed={showSavedFiles} onClick={() => setShowSavedFiles(true)}>Saved</button>
          </div>
        </PageHero>
      )}

      {(rootPath || loadingInitial) && filtersOpen && (
        <FilterPanel
          label="Search and sort clips"
          onClear={clearFilters}
          footer={!showSavedFiles && (
            <FormControlLabel
              className="search-group-sessions"
              control={
                <Checkbox
                  checked={options?.groupClipsBySession !== false}
                  disabled={!options || !DATE_SORTS.includes(sort)}
                  onChange={(e) => updateOptions({ groupClipsBySession: e.target.checked })}
                />
              }
              label="Group by session"
            />
          )}
        >
          <div className="field">
            <label className="field-label" htmlFor="local-search-name">Clip name</label>
            <TextField
              fullWidth
              id="local-search-name"
              placeholder="Search by name"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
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
            <label className="field-label" htmlFor="local-search-game">Game</label>
            <Autocomplete
              id="local-search-game"
              options={summary?.games || []}
              noOptionsText="No games found"
              value={game}
              isOptionEqualToValue={(option, value) => option === value}
              onChange={(_e, newValue) => setGame(newValue)}
              renderInput={(params) => <TextField {...params} fullWidth placeholder="Search game" />}
            />
          </div>
          {showSavedFiles && (
            <div className="field">
              <label className="field-label" htmlFor="local-search-tags">Tags</label>
              <Autocomplete
                id="local-search-tags"
                multiple
                filterSelectedOptions
                options={summary?.tags || []}
                noOptionsText="No tags found"
                value={tags}
                getOptionLabel={(tag) => tag.label ?? tag}
                getOptionKey={(tag) => tag.id ?? tag}
                isOptionEqualToValue={(option, value) => (option.id ?? option) === (value.id ?? value)}
                onChange={(_e, newValue) => setTags(newValue)}
                renderInput={(params) => <TextField {...params} fullWidth placeholder="People in the clip" />}
              />
            </div>
          )}
          <div className="field">
            <label className="field-label" id="local-uploaded-label">Uploads</label>
            <Select
              fullWidth
              labelId="local-uploaded-label"
              id="local-uploaded"
              value={uploaded === null ? "all" : uploaded ? "uploaded" : "notUploaded"}
              onChange={(e) => setUploaded({ uploaded: true, notUploaded: false }[e.target.value] ?? null)}
            >
              <MenuItem value="all">All clips</MenuItem>
              <MenuItem value="uploaded">Uploaded</MenuItem>
              <MenuItem value="notUploaded">Not uploaded</MenuItem>
            </Select>
          </div>
          <div className="field">
            <label className="field-label" id="local-sort-label">Sort by</label>
            <Select fullWidth labelId="local-sort-label" id="local-sort" value={sort} onChange={(e) => setSort(e.target.value)}>
              {SORT_GROUPS.flatMap((group, index) => [
                index > 0 && <Divider key={index} />,
                ...group.map((option) => (
                  <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
                )),
              ])}
            </Select>
          </div>
        </FilterPanel>
      )}

      {options && !options?.clipsFolder && (
        <div className="local-files-empty-state">
          <FolderOffIcon className="local-files-empty-icon" fontSize="large" />
          <h3>No clips folder set</h3>
          <button type="button" className="local-files-gate-button" onClick={chooseFolder}>
            Choose Folder
          </button>
        </div>
      )}

      {rootPath && newClipPaths.length > 0 && (
        <button type="button" className="local-files-new-clips" onClick={showNewClips}>
          {newClipPaths.length === 1 ? "1 new clip" : `${newClipPaths.length} new clips`}
        </button>
      )}

      {/* {indexing && <p className="local-files-indexing">Indexing clips...</p>} */}

      {clip && rootPath && editorOpen && (
        <AdvancedEditor
          key={clip.reloadKey}
          clip={clip}
          authSession={session}
          onSaveQueueEvent={onSaveQueueEvent}
          onUploadQueueEvent={onUploadQueueEvent}
          onClose={() => setEditorOpen(false)}
          triggerClipIndexRefresh={() => refreshFiles()}
          uploading={uploadingPaths.includes(clip.path)}
          saving={savingPaths.includes(clip.path)}
        />
      )}

      {clip && rootPath && !editorOpen && (
        <ClipEditor
          key={clip.reloadKey}
          clip={clip}
          authSession={session}
          onSaveQueueEvent={onSaveQueueEvent}
          onUploadQueueEvent={onUploadQueueEvent}
          onClose={() => setClip(null)}
          baseFolder={folderPath}
          onDelete={openDeleteModal}
          onNextClip={() => moveSelectedClip(1)}
          onPrevClip={() => moveSelectedClip(-1)}
          triggerClipIndexRefresh={() => refreshFiles()}
          onViewLinked={(linked) => setClip(clip.collection === "saved" ? { ...linked, savedPath: clip.path } : linked)}
          onGoToUpload={goToUpload}
          onRename={openRenameModal}
          onOpenEditor={() => setEditorOpen(true)}
          uploading={uploadingPaths.includes(clip.path)}
          saving={savingPaths.includes(clip.path)}
        />
      )}

      {(rootPath || loadingInitial) && (
        <ClipGrid
          clips={gridClips}
          baseFolder={folderPath}
          onSelect={(selectedClip) => setClip(selectedClip)}
          loading={gridLoading}
          loadingMore={loadingPage && clips.length > 0}
          hasMore={hasMore}
          onLoadMore={loadNextPage}
          scrollElement={scrollElement}
          groupBySession={options?.groupClipsBySession !== false && DATE_SORTS.includes(sort)}
          onContextMenuAction={openContextMenu}
        />
      )}

      {!gridClips.length && !gridLoading && rootPath && initialLoadComplete && (
        <div className="local-files-empty-state">
          <FolderOffIcon className="local-files-empty-icon" fontSize="large" />
          <h3>{loadError ? "Couldn't load clips" : activeFilters ? "No matching clips" : "No clips found"}</h3>
          <p>
            {loadError
              ? "Something went wrong reading this folder. Try refreshing."
              : activeFilters
                ? "No clips match your filters."
                : "Clips saved or added to this folder will show up here."}
          </p>
          {!loadError && activeFilters > 0 && (
            <Button size="small" variant="outlined" sx={{ marginTop: "10px" }} onClick={clearFilters}>Clear filters</Button>
          )}
        </div>
      )}

      {deleteClipModalOpen && (
        <div className="delete-modal">
          <div className="delete-modal-content" ref={deleteModalRef}>
            {isDeletingClip ? (
              <p>{keepScreen ? "Deleting the other screens..." : "Deleting clip..."}</p>
            ) : (
              <>
                <div className="delete-modal-message">
                  {keepScreen
                    ? `Keep only the ${screenToDelete.label.toLowerCase()} and delete the other screens?`
                    : screenToDelete
                      ? `Are you sure you want to delete the ${screenToDelete.label.toLowerCase()}?`
                      : deleteGroupSize > 1
                        ? "Are you sure you want to delete this clip and all its screens?"
                        : "Are you sure you want to delete this clip?"}
                </div>
                <div style={{ display: "flex", marginLeft: "auto", marginRight: "auto", marginTop: "20px", width: "fit-content", gap: "12px" }}>
                  <button className="cancel-button" onClick={() => setDeleteClipModalOpen(false)}>Cancel</button>
                  <button className="delete-button" onClick={() => deleteSelected(!screenToDelete)}>
                    {keepScreen ? "Delete" : screenToDelete ? "Delete screen" : deleteGroupSize > 1 ? "Delete all" : "Delete"}
                  </button>
                </div>
            </>)}
          </div>
        </div>
      )}

      {renameModalOpen && (
        <div className="delete-modal">
          <div className="delete-modal-content rename" ref={renameModalRef}>
            <div className="delete-modal-message">
              Rename clip:
            </div>
            <TextField
              value={renameValue}
              onChange={(e) => {
                setRenameValue(e.target.value);
                setRenameError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  handleRenameClip();
                }
                if (e.key === "Escape") {
                  setRenameModalOpen(false);
                }
              }}
              autoFocus
              fullWidth
              margin="normal"
            />
            {renameError && (
              <p className="auth-error" style={{ margin: "8px 0 0", textAlign: "center" }}>{renameError}</p>
            )}
            <div style={{ display: "flex", marginLeft: "auto", marginRight: "auto", marginTop: "20px", width: "fit-content", gap: "12px" }}>
              <button className="cancel-button" onClick={() => setRenameModalOpen(false)}>Cancel</button>
              <button className="rename-button" onClick={handleRenameClip}>Rename</button>
            </div>
          </div>
        </div>
      )}

      {contextMenu && (
        <ClipContextMenu
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
          disabled={uploadingPaths.includes(contextMenu.clip.path) || savingPaths.includes(contextMenu.clip.path)}
          onOpen={() => setClip(contextMenu.clip)}
          onOpenEditor={contextMenu.clip.collection === "saved" ? undefined : () => {
            setClip(contextMenu.clip);
            setEditorOpen(true);
          }}
          onOpenInExplorer={async () => {
            const response = await window.clipx?.openInExplorer?.(contextMenu.clip.path);
            if (!response) {
              setError("Failed to open in Explorer. Please check if the file exists and try again.");
            }
          }}
          onViewOriginal={contextMenu.original ? () => setClip({ ...contextMenu.original, savedPath: contextMenu.clip.path }) : undefined}
          onGoToUpload={contextMenu.clip.uploadId ? () => goToUpload(contextMenu.clip.uploadId) : undefined}
          onRename={() => openRenameModal(contextMenu.clip)}
          onDelete={() => openDeleteModal(contextMenu.clip)}
        />
      )}

      {error && (
        <div className="error-modal">
          <p>{error}</p>
          <button className="cancel-button" onClick={() => setError(null)}>Ok</button>
        </div>
      )}
    </OverlayScrollbarsComponent>
  );
}

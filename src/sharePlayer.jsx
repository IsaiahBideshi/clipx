import { createRoot } from "react-dom/client";
import VideoPlayer from "./components/VideoPlayer.jsx";
import { usePlayerPrefs } from "./lib/playerPrefs.js";

const VIEWER_ID_STORAGE_KEY = "clipx:viewerId";

function getViewerId() {
  let id = localStorage.getItem(VIEWER_ID_STORAGE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(VIEWER_ID_STORAGE_KEY, id);
  }
  return id;
}

function recordView(clipId) {
  fetch("/api/clips/views", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clipId, anonId: getViewerId() }),
  }).catch((error) => console.error("Failed to record the view:", error));
}

function SharePlayer({ clipId, src, originalSrc }) {
  const { volume, muted, setVolume, setMuted } = usePlayerPrefs();

  return (
    <VideoPlayer
      className="video-player-shell-fill"
      src={src}
      originalSrc={originalSrc}
      volume={volume}
      muted={muted}
      onVolumeChange={({ volume: v, muted: m }) => {
        setVolume(v);
        setMuted(m);
      }}
      onWatched={() => recordView(clipId)}
    />
  );
}

const container = document.getElementById("clip-player");
createRoot(container).render(
  <SharePlayer
    clipId={container.dataset.clipId}
    src={container.dataset.src}
    originalSrc={container.dataset.originalSrc}
  />
);

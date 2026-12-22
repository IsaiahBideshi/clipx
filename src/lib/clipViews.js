const MIN_WATCH_SECONDS = 3;

export function hasWatched(played, duration) {
  let watched = 0;
  for (let i = 0; i < played.length; i += 1) {
    watched += played.end(i) - played.start(i);
  }
  return watched >= Math.min(MIN_WATCH_SECONDS, duration / 2);
}

export function formatCount(count) {
  return new Intl.NumberFormat("en-US", { notation: "compact" }).format(count);
}

export function formatViews(views) {
  return `${formatCount(views)} view${views === 1 ? "" : "s"}`;
}

const MAX_TRACK_VOLUME = 2;
export const LEVEL_SEPARATOR = "|";
export const MIX_LIMITER = "alimiter=level=false:latency=true";
const FILL_MISSING_TIMES = "asetpts='if(isnan(PTS),STARTPTS+NB_CONSUMED_SAMPLES/SR/TB,PTS)'";

export function getMixTracks(audioTracks) {
  const tracks = Array.isArray(audioTracks) ? audioTracks : [];
  return tracks.length > 1 && tracks.every((track) => track.kind)
    ? tracks.filter((track) => track.kind !== "mix")
    : [];
}

export function getLevelKey(index, addedPath = null) {
  return addedPath ? `${addedPath}${LEVEL_SEPARATOR}${index}` : index;
}

export function buildMix(tracks, levels, addedPath = null) {
  const mix = tracks.map((track) => {
    const level = levels?.[getLevelKey(track.index, addedPath)];
    return { index: track.index, volume: level?.muted ? 0 : (level?.volume ?? 100) / 100 };
  });
  return mix.some((track) => track.volume !== 1) ? mix : null;
}

function getMixedTracks(mix) {
  return (Array.isArray(mix) ? mix : [])
    .filter((track) => Number.isInteger(track?.index) && track.index > 1)
    .map((track) => ({ index: track.index, volume: Math.min(Math.max(Number(track.volume) || 0, 0), MAX_TRACK_VOLUME) }));
}

export function buildAudioFilter(mix, audioInput, label) {
  const tracks = getMixedTracks(mix);
  if (!tracks.length) {
    return `[${audioInput}:a:0]anull`;
  }

  const inputs = tracks.map((track, position) => `[${audioInput}:a:${track.index - 1}]volume=${track.volume}[${label}${position}]`).join(";");
  const labels = tracks.map((_track, position) => `[${label}${position}]`).join("");
  return `${inputs};${labels}amix=inputs=${tracks.length}:normalize=0,${FILL_MISSING_TIMES}`;
}

export function buildAudioOutputOptions(mix, audioInput = 0) {
  if (!getMixedTracks(mix).length) {
    return ["-map", "0:v:0", "-map", `${audioInput}:a:0?`, "-c", "copy"];
  }

  return [
    "-filter_complex", `${buildAudioFilter(mix, audioInput, "a")},${MIX_LIMITER}[mix]`,
    "-map", "0:v:0",
    "-map", "[mix]",
    "-c:v", "copy",
    "-c:a", "aac",
    "-b:a", "192k",
  ];
}

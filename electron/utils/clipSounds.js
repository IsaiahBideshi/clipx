export const SOUND_EXTENSIONS = [".mp3", ".wav", ".ogg", ".m4a", ".flac"];
export const MAX_SOUND_BYTES = 50 * 1024 * 1024;
export const MAX_SOUND_SECONDS = 600;
const SAMPLE_RATE = 48000;
const MAX_GAIN = 4;

export function getSoundExtension(name) {
  const extension = /\.[^.]+$/.exec(String(name ?? ""))?.[0].toLowerCase();
  return SOUND_EXTENSIONS.includes(extension) ? extension : null;
}

export function areSoundsValid(sounds) {
  return Array.isArray(sounds) && sounds.every((sound) => {
    const { path, at, from, length, gain, fadeIn, fadeOut } = sound ?? {};
    return (
      typeof path === "string" &&
      [at, from, length, gain, fadeIn, fadeOut].every((value) => Number.isFinite(value) && value >= 0) &&
      length > 0 &&
      gain <= MAX_GAIN
    );
  });
}

export function buildSilence(duration) {
  return `anullsrc=r=${SAMPLE_RATE}:cl=stereo,atrim=duration=${duration.toFixed(6)}`;
}

export function buildSoundFilters(sounds, firstInput, start, base, output) {
  const filters = sounds.map(({ at, from, length, gain, fadeIn, fadeOut }, index) => {
    const skipped = start - at;
    return [
      `[${firstInput + index}:a:0]atrim=start=${from.toFixed(6)}:duration=${length.toFixed(6)}`,
      "asetpts=PTS-STARTPTS",
      `aformat=sample_rates=${SAMPLE_RATE}`,
      "pan=stereo|FL<FL+FC|FR<FR+FC",
      `volume=${gain}`,
      fadeIn > 0 && `afade=t=in:d=${fadeIn}`,
      fadeOut > 0 && `afade=t=out:st=${Math.max(0, length - fadeOut).toFixed(6)}:d=${fadeOut}`,
      ...(skipped > 0
        ? [`atrim=start=${skipped.toFixed(6)}`, "asetpts=PTS-STARTPTS"]
        : [`adelay=${Math.round(-skipped * SAMPLE_RATE)}S:all=1`]),
    ].filter(Boolean).join(",") + `[sound${index}]`;
  });
  const labels = sounds.map((_sound, index) => `[sound${index}]`).join("");
  return [...filters, `${base}${labels}amix=inputs=${sounds.length + 1}:duration=first:normalize=0${output}`];
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { buildAudioFilter, buildAudioOutputOptions, MIX_LIMITER } from "./audioMix.js";
import { buildEffectFilters } from "./clipEffects.js";
import { buildSilence, buildSoundFilters } from "./clipSounds.js";
import { FRAME_MIDDLE_SECONDS, getFrameSize, getPartFrames, joinSections, needsEncoding } from "./clipSections.js";

const DECODER_THREADS = 2;
const JOIN_FADE_SECONDS = 0.005;
const DEFAULT_FRAME_RATE = 60;

export function killOnAbort(command, signal) {
  const kill = () => (command.ffmpegProc ? command.kill() : command.once("start", () => command.kill()));
  if (signal?.aborted) {
    kill();
  } else {
    signal?.addEventListener("abort", kill, { once: true });
  }
  return command;
}

export function lowerPriority(command) {
  return command.on("start", () => {
    try {
      os.setPriority(command.ffmpegProc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {}
  });
}

function buildSoundOutputOptions(sounds, duration, mix, audioInput, muted) {
  const base = muted
    ? `${buildSilence(duration)}[base]`
    : `${buildAudioFilter(mix, audioInput, "a")},aresample=async=1:first_pts=0,apad,atrim=duration=${duration.toFixed(6)}[base]`;
  return [
    "-filter_complex", [base, ...buildSoundFilters(sounds.list, audioInput + 1, sounds.start, "[base]", "[sounds]"), `[sounds]${MIX_LIMITER}[mix]`].join(";"),
    "-map", "0:v:0",
    "-map", "[mix]",
    "-c:v", "copy",
    "-c:a", "aac",
    "-b:a", "192k",
  ];
}

export async function renderClipSegment(videoPath, startTime, endTime, outputPath, mix = null, screen = null, signal = null, muted = false, sounds = null) {
  await new Promise((resolve, reject) => {
    const command = killOnAbort(ffmpeg(videoPath), signal).setStartTime(startTime);
    if (screen) {
      const audioStart = startTime + screen.shift;
      command.input(screen.audioPath);
      if (audioStart >= 0) {
        command.seekInput(audioStart);
      } else {
        command.inputOptions(["-itsoffset", String(-audioStart)]);
      }
    }
    const audioInput = screen ? 1 : 0;
    const withoutSounds = muted ? ["-map", "0:v:0", "-c", "copy"] : buildAudioOutputOptions(mix, audioInput);
    sounds?.list.forEach((sound) => command.input(sound.path));
    command
      .setDuration(endTime - startTime)
      .output(outputPath)
      .format("mp4")
      .outputOptions([...(sounds ? buildSoundOutputOptions(sounds, endTime - startTime, mix, audioInput, muted) : withoutSounds), "-movflags +faststart"])
      .on("end", resolve)
      .on("error", reject)
      .run();
  });
}

function alignToFrames(section, fileRate, frameRate) {
  const { start, end, gap, speed } = section;
  if (!fileRate) {
    return { from: start, to: end, length: (end - start) / speed, gap };
  }

  const { firstFrame, endFrame, count } = getPartFrames(section, fileRate, frameRate);
  return {
    from: Math.max(0, (firstFrame - 0.25) / fileRate),
    to: (endFrame - 0.25) / fileRate,
    length: count / frameRate,
    gap: Math.round(gap * frameRate) / frameRate,
  };
}

function getExactRate(frameRate) {
  const whole = Math.round(frameRate * 1.001);
  return Math.abs(whole / 1.001 - frameRate) < 0.01 ? `${whole * 1000}/1001` : frameRate;
}

function buildFrameFilters(frame, { crop }, vertical) {
  const size = `${frame.width}:${frame.height}`;
  return vertical
    ? [`scale=${size}:force_original_aspect_ratio=increase`, `crop=${size}:(iw-ow)*${crop}:(ih-oh)/2`, "setsar=1"]
    : [`scale=${size}:force_original_aspect_ratio=decrease`, `pad=${size}:(ow-iw)/2:(oh-ih)/2`, "setsar=1"];
}

function buildTempoFilters(speed) {
  const filters = [];
  let left = speed;
  while (left > 2 || left < 0.5) {
    const step = left > 2 ? 2 : 0.5;
    filters.push(`atempo=${step}`);
    left /= step;
  }
  return left === 1 ? filters : [...filters, `atempo=${left}`];
}

function parseTimemark(timemark) {
  return String(timemark).split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

function getFrameTimes(sections, getRate, frameRate) {
  return sections.flatMap((section) => {
    const { start, end, at, speed, gap } = section;
    const { count, getMiddle } = getPartFrames(section, getRate(section), frameRate);
    const gapStart = at + (end - start) / speed;
    return [
      ...Array.from({ length: count }, (_value, index) => getMiddle(index)),
      ...Array.from({ length: Math.round(gap * frameRate) }, (_value, index) => gapStart + (index + 0.5) / frameRate),
    ];
  });
}

function placeSpans(spans, frameTimes, start, frameRate) {
  const placed = [];
  let time = start;
  let frame = 0;
  let from = 0;
  for (const { length, png } of spans) {
    time += length;
    const first = frame;
    while (frame < frameTimes.length && frameTimes[frame] < time - FRAME_MIDDLE_SECONDS) {
      frame += 1;
    }
    if (frame > first) {
      const to = Math.round(((frame - 0.25) / frameRate) * 1_000_000) / 1_000_000;
      placed.push({ length: to - from, png });
      from = to;
    }
  }
  return placed;
}

async function writeLayer(dir, { left, top, pngs, spans }, name) {
  await Promise.all(pngs.map((png, index) => fs.promises.writeFile(path.join(dir, `${name}-${index}.png`), png)));
  const listPath = path.join(dir, `${name}.txt`);
  const entries = spans.map(({ length, png }) => `file ${name}-${png}.png\noption framerate 1000\nduration ${length.toFixed(6)}\n`);
  await fs.promises.writeFile(listPath, `ffconcat version 1.0\n${entries.join("")}`);
  return { left, top, listPath };
}

async function renderSections(clipPath, sections, outputPath, { getInfo, mix, vertical, layers: drawnLayers, layersDir, effects, sounds, signal, onProgress }) {
  const getAudioPath = ({ clip }) => clip?.path ?? clipPath;
  const getVideoPath = (section) => section.screen?.path ?? getAudioPath(section);
  const getMix = ({ clip }) => (clip ? clip.mix : mix);
  const videoPaths = [...new Set(sections.map(getVideoPath))];
  const audioPaths = [...new Set(sections.map(getAudioPath))];
  const infos = new Map(await Promise.all([...new Set([...audioPaths, ...videoPaths])].map(async (filePath) => [filePath, await getInfo(filePath)])));
  const videos = videoPaths.map((filePath) => infos.get(filePath));
  const hasAudio = audioPaths.some((filePath) => infos.get(filePath).hasAudio);
  const hasSound = hasAudio || sounds.length > 0;
  const hasEffects = effects.length > 0;
  const knownRate = videos.every((info) => info.frameRate) ? Math.max(...videos.map((info) => info.frameRate)) : null;
  const frameRate = knownRate ?? (hasEffects ? DEFAULT_FRAME_RATE : null);
  const changesRate = Boolean(frameRate) && (hasEffects || sections.some(({ speed }) => speed !== 1) || videos.some((info) => info.frameRate !== frameRate));
  const bitrate = Math.max(...videos.map((info) => info.bitrate ?? 0));
  const frame = videos.every((info) => info.width && info.height) ? getFrameSize(videos, vertical) : null;
  if ((vertical || hasEffects) && !frame) {
    throw new Error("Couldn't read the size of this clip's video.");
  }

  const parts = sections.map((section) => {
    const info = infos.get(getVideoPath(section));
    return { ...section, info, ...alignToFrames(section, frameRate && info.frameRate, frameRate) };
  });
  const duration = parts.reduce((total, { length, gap }) => total + length + gap, 0);
  const layerRate = frameRate ?? DEFAULT_FRAME_RATE;
  const frameTimes = drawnLayers.length || hasEffects
    ? getFrameTimes(sections, (section) => infos.get(getVideoPath(section)).frameRate ?? layerRate, layerRate)
    : [];
  const layers = await Promise.all(drawnLayers.map((layer, index) => (
    writeLayer(layersDir, { ...layer, spans: placeSpans(layer.spans, frameTimes, sections[0].at, layerRate) }, index)
  )));
  const command = lowerPriority(killOnAbort(ffmpeg(), signal));
  const filters = [];
  let inputs = 0;

  parts.forEach((part, index) => {
    const { from, to, length, gap, speed, muted, screen, info } = part;
    const read = [`-t ${(to - from).toFixed(6)}`, `-threads ${DECODER_THREADS}`];
    const videoInput = inputs++;
    command.input(getVideoPath(part)).inputOptions([`-ss ${from.toFixed(6)}`, ...read]);

    const video = [
      speed === 1 ? "setpts=PTS-STARTPTS" : `setpts=(PTS-STARTPTS)/${speed}`,
      ...(frame && (vertical || info.width !== frame.width || info.height !== frame.height) ? buildFrameFilters(frame, part, vertical) : videoPaths.length > 1 ? ["setsar=1"] : []),
      ...(changesRate ? [`fps=${getExactRate(frameRate)}`, "tpad=stop=2:stop_mode=clone", `trim=end_frame=${Math.round(length * frameRate)}`] : []),
      ...(gap ? [`tpad=stop_duration=${gap.toFixed(6)}:color=black`] : []),
    ];
    filters.push(`[${videoInput}:v:0]${video.join(",")}[v${index}]`);

    if (hasAudio && !infos.get(getAudioPath(part)).hasAudio) {
      filters.push(`${buildSilence(length + gap)}[a${index}]`);
    } else if (hasAudio) {
      const audioInput = screen ? inputs++ : videoInput;
      if (screen) {
        command.input(getAudioPath(part)).inputOptions([`-ss ${Math.max(0, from + screen.shift).toFixed(6)}`, ...read, "-vn"]);
      }
      const chain = [
        buildAudioFilter(getMix(part), audioInput, `s${index}t`),
        "aresample=async=1:first_pts=0",
        ...buildTempoFilters(speed),
        muted && "volume=0",
        "apad",
        `atrim=duration=${(length + gap).toFixed(6)}`,
        index > 0 && `afade=t=in:d=${JOIN_FADE_SECONDS}`,
        index < parts.length - 1 && `afade=t=out:st=${(length - JOIN_FADE_SECONDS).toFixed(6)}:d=${JOIN_FADE_SECONDS}`,
      ];
      filters.push(`${chain.filter(Boolean).join(",")}[a${index}]`);
    }
  });

  const labels = parts.map((_part, index) => (hasAudio ? `[v${index}][a${index}]` : `[v${index}]`)).join("");
  const getVideoLabel = (layer) => (layer === layers.length ? "[video]" : `[under${layer}]`);
  filters.push(`${labels}concat=n=${parts.length}:v=1:a=${hasAudio ? 1 : 0}${hasEffects ? "[plain]" : getVideoLabel(0)}${hasAudio ? "[joined]" : ""}`);
  if (hasEffects) {
    filters.push(...buildEffectFilters(effects, { frame, frameTimes, frameRate, exactRate: getExactRate(frameRate) }, "[plain]", getVideoLabel(0)));
  }
  layers.forEach(({ left, top, listPath }, index) => {
    command.input(listPath).inputOptions(["-f concat", "-safe 0"]);
    filters.push(`[${inputs++}:v:0]format=yuva420p[layer${index}]`, `${getVideoLabel(index)}[layer${index}]overlay=${left}:${top}${getVideoLabel(index + 1)}`);
  });
  if (sounds.length) {
    if (!hasAudio) {
      filters.push(`${buildSilence(duration)}[joined]`);
    }
    filters.push(...buildSoundFilters(sounds, inputs, sections[0].at, "[joined]", "[sounds]"));
    sounds.forEach((sound) => command.input(sound.path));
  }
  if (hasSound) {
    filters.push(`${sounds.length ? "[sounds]" : "[joined]"}${sounds.length || sections.some(getMix) ? MIX_LIMITER : "anull"}[audio]`);
  }

  await new Promise((resolve, reject) => {
    let lastPercent = 0;
    command
      .complexFilter(filters)
      .output(outputPath)
      .format("mp4")
      .outputOptions([
        "-map [video]",
        ...(hasSound ? ["-map [audio]", "-c:a aac", "-b:a 192k"] : []),
        "-c:v libx264",
        "-preset veryfast",
        "-crf 18",
        ...(bitrate ? [`-maxrate ${bitrate}`, `-bufsize ${bitrate * 2}`] : []),
        "-force_key_frames expr:gte(t,n_forced*2)",
        "-pix_fmt yuv420p",
        "-movflags +faststart",
      ])
      .on("progress", ({ timemark }) => {
        const percent = Math.min(99, Math.floor((parseTimemark(timemark) / duration) * 100));
        if (percent > lastPercent) {
          lastPercent = percent;
          onProgress(percent);
        }
      })
      .on("end", resolve)
      .on("error", reject)
      .run();
  });
  return duration;
}

export async function renderClip(clipPath, sections, outputPath, { getInfo, mix = null, vertical = false, layers = [], effects = [], sounds = [], signal = null, onProgress = () => {} }) {
  const joined = joinSections(sections);
  if (needsEncoding(sections, vertical, layers.length > 0 || effects.length > 0)) {
    const layersDir = layers.length ? await fs.promises.mkdtemp(path.join(os.tmpdir(), "clipx-layers-")) : null;
    try {
      return await renderSections(clipPath, joined, outputPath, { getInfo, mix, vertical, layers, layersDir, effects, sounds, signal, onProgress });
    } finally {
      if (layersDir) {
        await fs.promises.rm(layersDir, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 })
          .catch((error) => console.error("ClipX: Failed to delete a clip's text and images:", error));
      }
    }
  }

  const [{ start, end, at, clip, screen, muted }] = joined;
  const audioPath = clip?.path ?? clipPath;
  const silent = muted || (sounds.length > 0 && !(await getInfo(audioPath)).hasAudio);
  await renderClipSegment(
    screen?.path ?? audioPath,
    start,
    end,
    outputPath,
    clip ? clip.mix : mix,
    screen && { audioPath, shift: screen.shift },
    signal,
    silent,
    sounds.length ? { list: sounds, start: at } : null
  );
  return end - start;
}

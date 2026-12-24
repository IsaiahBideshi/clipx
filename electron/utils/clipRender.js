import os from "node:os";
import ffmpeg from "fluent-ffmpeg";
import { buildAudioFilter, buildAudioOutputOptions, MIX_LIMITER } from "./audioMix.js";
import { joinSections } from "./clipSections.js";

const DECODER_THREADS = 2;
const JOIN_FADE_SECONDS = 0.005;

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

export async function renderClipSegment(videoPath, startTime, endTime, outputPath, mix = null, screen = null, signal = null) {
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
    command
      .setDuration(endTime - startTime)
      .output(outputPath)
      .format("mp4")
      .outputOptions([...buildAudioOutputOptions(mix, screen ? 1 : 0), "-movflags +faststart"])
      .on("end", resolve)
      .on("error", reject)
      .run();
  });
}

function alignToFrames({ start, end, gap }, frameRate) {
  if (!frameRate) {
    return { from: start, to: end, length: end - start, gap };
  }

  const firstFrame = Math.floor(start * frameRate + 0.001);
  const endFrame = Math.max(firstFrame + 1, Math.floor(end * frameRate + 0.001));
  return {
    from: Math.max(0, (firstFrame - 0.25) / frameRate),
    to: (endFrame - 0.25) / frameRate,
    length: (endFrame - firstFrame) / frameRate,
    gap: Math.round(gap * frameRate) / frameRate,
  };
}

function parseTimemark(timemark) {
  return String(timemark).split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

async function renderSections(videoPath, sections, outputPath, { info, mix, screen, signal, onProgress }) {
  const parts = sections.map((section) => alignToFrames(section, info.frameRate));
  const duration = parts.reduce((total, { length, gap }) => total + length + gap, 0);
  const command = lowerPriority(killOnAbort(ffmpeg(), signal));
  const filters = [];

  parts.forEach(({ from, to, length, gap }, index) => {
    const read = [`-t ${(to - from).toFixed(6)}`, `-threads ${DECODER_THREADS}`];
    command.input(videoPath).inputOptions([`-ss ${from.toFixed(6)}`, ...read]);
    if (screen) {
      command.input(screen.audioPath).inputOptions([`-ss ${Math.max(0, from + screen.shift).toFixed(6)}`, ...read, "-vn"]);
    }

    const videoInput = screen ? index * 2 : index;
    filters.push(`[${videoInput}:v:0]setpts=PTS-STARTPTS${gap ? `,tpad=stop_duration=${gap.toFixed(6)}:color=black` : ""}[v${index}]`);
    if (info.hasAudio) {
      const chain = [
        buildAudioFilter(mix, screen ? videoInput + 1 : videoInput, `s${index}t`),
        "aresample=async=1:first_pts=0",
        "apad",
        `atrim=duration=${(length + gap).toFixed(6)}`,
        index > 0 && `afade=t=in:d=${JOIN_FADE_SECONDS}`,
        index < parts.length - 1 && `afade=t=out:st=${(length - JOIN_FADE_SECONDS).toFixed(6)}:d=${JOIN_FADE_SECONDS}`,
      ];
      filters.push(`${chain.filter(Boolean).join(",")}[a${index}]`);
    }
  });

  const labels = parts.map((_part, index) => (info.hasAudio ? `[v${index}][a${index}]` : `[v${index}]`)).join("");
  filters.push(`${labels}concat=n=${parts.length}:v=1:a=${info.hasAudio ? "1[video][joined]" : "0[video]"}`);
  if (info.hasAudio) {
    filters.push(`[joined]${mix ? MIX_LIMITER : "anull"}[audio]`);
  }

  await new Promise((resolve, reject) => {
    let lastPercent = 0;
    command
      .complexFilter(filters)
      .output(outputPath)
      .format("mp4")
      .outputOptions([
        "-map [video]",
        ...(info.hasAudio ? ["-map [audio]", "-c:a aac", "-b:a 192k"] : []),
        "-c:v libx264",
        "-preset veryfast",
        "-crf 18",
        ...(info.bitrate ? [`-maxrate ${info.bitrate}`, `-bufsize ${info.bitrate * 2}`] : []),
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

export async function renderClip(videoPath, sections, outputPath, { getInfo, mix = null, screen = null, signal = null, onProgress = () => {} }) {
  const joined = joinSections(sections);
  if (joined.length === 1) {
    const [{ start, end }] = joined;
    await renderClipSegment(videoPath, start, end, outputPath, mix, screen, signal);
    return end - start;
  }

  const [video, audio] = await Promise.all([getInfo(videoPath), screen ? getInfo(screen.audioPath) : null]);
  return renderSections(videoPath, joined, outputPath, {
    info: { ...video, hasAudio: (audio || video).hasAudio },
    mix,
    screen,
    signal,
    onProgress,
  });
}

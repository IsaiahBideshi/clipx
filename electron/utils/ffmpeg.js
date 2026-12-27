import fs from "fs";
import { execFile } from "child_process";
import { promisify } from "util";
import ffmpegStaticPath from "ffmpeg-static";
import { app } from "electron";

const execFileAsync = promisify(execFile);

export function resolveFfmpegPath(ffmpegPath) {
  if (!ffmpegPath) {
    return null;
  }

  if (!app.isPackaged) {
    return ffmpegPath;
  }

  const unpackedPath = ffmpegPath.replace(/app\.asar([\\/])/g, "app.asar.unpacked$1");
  return fs.existsSync(unpackedPath) ? unpackedPath : ffmpegPath;
}

export async function getMediaInfo(filePath) {
  const { stderr } = await execFileAsync(resolveFfmpegPath(ffmpegStaticPath), ["-hide_banner", "-i", filePath], { windowsHide: true }).catch((error) => error);
  const duration = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(stderr));
  const frameRate = /Video: .*?([\d.]+) fps/.exec(String(stderr));
  const size = /Video: .*?, (\d+)x(\d+)/.exec(String(stderr));
  const bitrate = /Duration: .*?bitrate: (\d+) kb\/s/.exec(String(stderr));
  return {
    duration: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : null,
    frameRate: Number(frameRate?.[1]) || null,
    width: Number(size?.[1]) || null,
    height: Number(size?.[2]) || null,
    bitrate: Number(bitrate?.[1]) * 1000 || null,
    hasAudio: /Stream #.*: Audio: /.test(String(stderr)),
  };
}
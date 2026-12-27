import ffmpeg from "fluent-ffmpeg";

import { getMediaInfo } from "./ffmpeg.js";

export async function copyScreenAudio(videoPath, audioPath, outputPath) {
  const [{ duration: audioDuration }, { duration: videoDuration }] = await Promise.all([getMediaInfo(audioPath), getMediaInfo(videoPath)]);
  if (audioDuration === null || videoDuration === null) {
    throw new Error("Couldn't read the recordings' lengths.");
  }

  const shift = audioDuration - videoDuration;
  await new Promise((resolve, reject) => {
    const command = ffmpeg(videoPath).input(audioPath);
    if (shift >= 0) {
      command.seekInput(shift);
    } else {
      command.inputOptions(["-itsoffset", String(-shift)]);
    }
    command
      .output(outputPath)
      .format("mp4")
      .outputOptions(["-map", "0:v:0", "-map", "1:a?", "-c", "copy"])
      .on("end", resolve)
      .on("error", reject)
      .run();
  });
}

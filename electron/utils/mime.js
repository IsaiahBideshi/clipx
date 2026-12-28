import path from "path";

export function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".wav":
      return "audio/wav";
    case ".ogg":
      return "audio/ogg";
    case ".mp3":
      return "audio/mpeg";
    case ".flac":
      return "audio/flac";
    case ".mp4":
      return "video/mp4";
    case ".m4a":
      return "audio/mp4";
    case ".webm":
      return "video/webm";
    case ".mkv":
      return "video/x-matroska";
    case ".mov":
      return "video/quicktime";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

const IMAGE_STARTS = [
  { extension: ".png", start: "\x89PNG" },
  { extension: ".jpg", start: "\xff\xd8\xff" },
  { extension: ".gif", start: "GIF8" },
  { extension: ".webp", start: "RIFF" },
];

export function getImageExtension(bytes) {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  const type = IMAGE_STARTS.find((image) => start.startsWith(image.start));
  return !type || (type.extension === ".webp" && !start.endsWith("WEBP")) ? null : type.extension;
}

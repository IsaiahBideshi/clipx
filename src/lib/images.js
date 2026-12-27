import { useEffect, useRef, useState } from "react";

export const IMAGE_TYPES = "image/png,image/jpeg,image/webp,image/gif";

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_PIXELS = 64_000_000;
const FASTEST_FRAME_SECONDS = 0.01;
const DEFAULT_FRAME_SECONDS = 0.1;
const TOUCHING_SECONDS = 0.00001;

export function getFrameSeconds(microseconds) {
  const seconds = (microseconds ?? 0) / 1_000_000;
  return seconds > FASTEST_FRAME_SECONDS ? seconds : DEFAULT_FRAME_SECONDS;
}

export function locateFrame(frames, time) {
  const total = frames[frames.length - 1].end;
  const place = time % total;
  const index = frames.findIndex(({ end }) => end > place + TOUCHING_SECONDS);
  return index === -1 ? { index: 0, left: total - place + frames[0].end } : { index, left: frames[index].end - place };
}

export function getImageSpans({ at, length }, frames, start, end) {
  const from = Math.max(at, start);
  const to = Math.min(at + length, end);
  const spans = from > start ? [{ length: from - start, frame: null }] : [];
  for (let time = from; to - time > TOUCHING_SECONDS;) {
    const { index, left } = locateFrame(frames, time - at);
    const next = Math.min(to, time + left);
    spans.push({ length: next - time, frame: index });
    time = next;
  }
  return [...spans, { length: 1, frame: null }];
}

function shrink(picture, width, height, frameCount) {
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height * frameCount)));
  const getSize = (pixels) => Math.max(1, Math.floor(pixels * scale));
  return createImageBitmap(picture, { resizeWidth: getSize(width), resizeHeight: getSize(height), resizeQuality: "high" });
}

async function readImage(src) {
  const response = await fetch(src);
  if (!response.ok) {
    throw new Error(`The image couldn't be read (${response.status}).`);
  }

  const blob = await response.blob();
  const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
  try {
    await decoder.tracks.ready;
    const { frameCount } = decoder.tracks.selectedTrack;
    if (frameCount < 2) {
      const picture = await createImageBitmap(blob);
      return [{ picture: await shrink(picture, picture.width, picture.height, 1), end: Infinity }];
    }

    const frames = [];
    let end = 0;
    for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
      const { image } = await decoder.decode({ frameIndex });
      end += getFrameSeconds(image.duration);
      frames.push({ picture: await shrink(image, image.displayWidth, image.displayHeight, frameCount), end });
      image.close();
    }
    return frames;
  } finally {
    decoder.close();
  }
}

export async function loadImage({ src, name }) {
  try {
    return await readImage(src);
  } catch (error) {
    console.error("Failed to load an image:", error);
    throw new Error(`Couldn't load "${name}". Check your connection, or delete it from the video.`);
  }
}

export function useImages(items) {
  const [images, setImages] = useState({});
  const loadsRef = useRef(new Map());

  useEffect(() => {
    const loads = loadsRef.current;
    const used = new Map(items.filter(({ kind }) => kind === "image").map((item) => [item.src, item]));
    for (const [src, load] of loads) {
      if (!used.has(src)) {
        loads.delete(src);
        load.then(({ frames = [] }) => frames.forEach(({ picture }) => picture.close()));
        setImages(({ [src]: _unused, ...left }) => left);
      }
    }
    for (const [src, item] of used) {
      if (!loads.has(src)) {
        const load = loadImage(item).then((frames) => ({ frames }), () => ({ failed: true }));
        loads.set(src, load);
        load.then((image) => {
          if (loads.get(src) === load) {
            setImages((current) => ({ ...current, [src]: image }));
          }
        });
      }
    }
  }, [items]);

  return images;
}

export async function importImage(file) {
  const wrongType = `"${file.name}" isn't a picture ClipX can use. Try a PNG, JPG, WebP or GIF.`;
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`"${file.name}" is too big. Pictures can be up to 50 MB.`);
  }

  const picture = await createImageBitmap(file).catch(() => {
    throw new Error(wrongType);
  });
  const filePath = await window.clipx.saveClipImage(new Uint8Array(await file.arrayBuffer()));
  if (!filePath) {
    throw new Error(wrongType);
  }
  return { src: `clipx://image?path=${encodeURIComponent(filePath)}`, name: file.name, ratio: picture.width / picture.height };
}

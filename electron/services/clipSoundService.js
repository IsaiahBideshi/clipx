import fs from "node:fs";
import path from "node:path";
import { app, shell } from "electron";

import { getSoundExtension, MAX_SOUND_BYTES } from "../utils/clipSounds.js";
import { deleteUnusedFiles, saveByHash } from "./clipImageService.js";
import { addSound, listSounds, removeSound } from "./clipIndexService.js";

const SEARCH_URL = "https://www.myinstants.com/en/search/";

function getSoundsDir() {
  return path.join(app.getPath("userData"), "clip-sounds");
}

function addPath(sound) {
  return { ...sound, path: path.join(getSoundsDir(), sound.file) };
}

export function listClipSounds() {
  return listSounds().map(addPath);
}

export async function saveClipSound({ bytes, name, duration } = {}) {
  const extension = getSoundExtension(name);
  if (!extension || !(bytes instanceof Uint8Array) || bytes.length > MAX_SOUND_BYTES || !(duration > 0)) {
    throw new TypeError("save-sound: Invalid sound");
  }

  const filePath = await saveByHash(getSoundsDir(), bytes, extension);
  const sound = { file: path.basename(filePath), name: path.basename(name, path.extname(name)), duration };
  addSound(sound);
  return addPath(sound);
}

export function removeClipSound(file) {
  if (typeof file === "string") {
    removeSound(file);
  }
}

export async function checkClipSounds(sounds) {
  for (const { path: soundPath, name } of sounds) {
    if (path.dirname(path.normalize(soundPath)) !== path.normalize(getSoundsDir())) {
      throw new TypeError("Invalid sound path");
    }
    await fs.promises.access(soundPath).catch(() => {
      throw new Error(`Couldn't find the sound "${name}". Delete it from the timeline or add it again.`);
    });
  }
}

export async function deleteUnusedClipSounds() {
  await deleteUnusedFiles(getSoundsDir(), listSounds().map(({ file }) => file));
}

export async function openSoundSearch(query) {
  await shell.openExternal(`${SEARCH_URL}?name=${encodeURIComponent(String(query ?? "").trim().slice(0, 100))}`);
}

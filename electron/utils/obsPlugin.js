import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

export const OBS_PLUGIN_NAME = "clipx-process-audio";
export const OBS_PLUGIN_DIR = fileURLToPath(new URL("../obs-plugin/", import.meta.url));
export const PROCESS_AUDIO_INPUT_KIND = "clipx_process_audio_capture";

export async function installObsPlugin(obsRoot) {
  const fileName = `${OBS_PLUGIN_NAME}.dll`;
  const plugin = await fs.promises.readFile(path.join(OBS_PLUGIN_DIR, fileName));
  const target = path.join(obsRoot, "plugins", OBS_PLUGIN_NAME, fileName);
  const installed = await fs.promises.readFile(target).catch(() => null);
  if (!installed?.equals(plugin)) {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, plugin);
  }
}

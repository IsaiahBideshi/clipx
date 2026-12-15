import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OBS_VERSION } from "../electron/utils/obsConfig.js";

export const OBS_PLUGIN_SOURCE_DIR = fileURLToPath(new URL("../obs-plugin/", import.meta.url));

export function getObsPluginStamp() {
  const hash = crypto.createHash("sha256");
  for (const file of fs.readdirSync(OBS_PLUGIN_SOURCE_DIR).sort()) {
    hash.update(fs.readFileSync(path.join(OBS_PLUGIN_SOURCE_DIR, file), "utf8").replace(/\r\n/g, "\n"));
  }
  return { obsVersion: OBS_VERSION, source: hash.digest("hex") };
}

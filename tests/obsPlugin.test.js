import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { OBS_PLUGIN_DIR, OBS_PLUGIN_NAME } from "../electron/utils/obsPlugin.js";
import { getObsPluginStamp } from "../scripts/obsPluginStamp.js";

test("the committed OBS plugin was built from the current source for the current OBS", () => {
  assert.ok(fs.existsSync(path.join(OBS_PLUGIN_DIR, `${OBS_PLUGIN_NAME}.dll`)));
  const built = JSON.parse(fs.readFileSync(path.join(OBS_PLUGIN_DIR, "build.json"), "utf8"));
  assert.deepEqual(built, getObsPluginStamp(), "Run npm run build:obs-plugin and commit electron/obs-plugin.");
});

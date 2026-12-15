import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { OBS_VERSION } from "../electron/utils/obsConfig.js";
import { OBS_PLUGIN_DIR, OBS_PLUGIN_NAME } from "../electron/utils/obsPlugin.js";
import { OBS_PLUGIN_SOURCE_DIR, getObsPluginStamp } from "./obsPluginStamp.js";

const MSYS2_BIN = "C:\\msys64\\ucrt64\\bin";
const headersDir = path.join(os.tmpdir(), "clipx-obs-headers", OBS_VERSION);
const libobsDir = path.join(headersDir, "libobs");
const frontendDir = path.join(headersDir, "frontend", "api");

async function downloadHeaders() {
  if (fs.existsSync(path.join(libobsDir, "obs-module.h")) && fs.existsSync(path.join(frontendDir, "obs-frontend-api.h"))) {
    return;
  }

  console.log(`Downloading OBS ${OBS_VERSION} headers.`);
  const response = await fetch(`https://github.com/obsproject/obs-studio/archive/refs/tags/${OBS_VERSION}.tar.gz`);
  if (!response.ok) {
    throw new Error(`Failed to download the OBS ${OBS_VERSION} source (${response.status}).`);
  }

  const extractDir = `${headersDir}.part`;
  const archive = path.join(extractDir, "obs.tar.gz");
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(archive));
  const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, ["-xzf", archive, "-C", extractDir, `obs-studio-${OBS_VERSION}/libobs`, `obs-studio-${OBS_VERSION}/frontend/api`]);
  fs.rmSync(headersDir, { recursive: true, force: true });
  fs.renameSync(path.join(extractDir, `obs-studio-${OBS_VERSION}`), headersDir);
  fs.rmSync(extractDir, { recursive: true, force: true });
}

function run(command, args) {
  const env = fs.existsSync(MSYS2_BIN) ? { ...process.env, PATH: `${MSYS2_BIN};${process.env.PATH}` } : process.env;
  try {
    execFileSync(command, args, { stdio: "inherit", env });
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`${command} wasn't found. Install MSYS2's UCRT64 gcc (pacman -S mingw-w64-ucrt-x86_64-gcc) or put it on PATH.`);
    }
    throw error;
  }
}

await downloadHeaders();
fs.writeFileSync(path.join(headersDir, "obsconfig.h"), "#pragma once\n#define OBS_RELEASE_CANDIDATE 0\n#define OBS_BETA 0\n");

const importLibs = ["obs", "obs-frontend-api"].map((name) => {
  const importLib = path.join(headersDir, `${name}.dll.a`);
  run("dlltool", ["-d", path.join(OBS_PLUGIN_SOURCE_DIR, `${name}.def`), "-l", importLib]);
  return importLib;
});
run("gcc", [
  "-std=gnu11", "-O2", "-Wall", "-shared", "-s", "-static-libgcc",
  `-I${libobsDir}`, `-I${frontendDir}`, `-I${headersDir}`,
  "-o", path.join(OBS_PLUGIN_DIR, `${OBS_PLUGIN_NAME}.dll`),
  path.join(OBS_PLUGIN_SOURCE_DIR, `${OBS_PLUGIN_NAME}.c`),
  ...importLibs, "-lole32", "-lmmdevapi",
]);
fs.writeFileSync(path.join(OBS_PLUGIN_DIR, "build.json"), `${JSON.stringify(getObsPluginStamp(), null, 2)}\n`);
console.log(`Built the OBS plugin for OBS ${OBS_VERSION}.`);

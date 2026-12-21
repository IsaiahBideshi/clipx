import fs from "fs";
import path from "path";

const REPORT_WRITE_MS = 250;

export function watchCrashReports(dir, onCrash) {
  const watcher = fs.watch(dir, (eventType, name) => {
    if (eventType === "rename" && name && fs.existsSync(path.join(dir, name))) {
      setTimeout(onCrash, REPORT_WRITE_MS, name);
    }
  });
  watcher.on("error", (error) => console.error("ClipX: Stopped watching for OBS crash reports:", error));
  return watcher;
}

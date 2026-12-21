import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { watchCrashReports } from "../electron/utils/crashReports.js";

test("only a new crash report counts as a crash", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clipx-crashes-"));
  const oldReport = path.join(dir, "Crash old.txt");
  fs.writeFileSync(oldReport, "old");
  await delay(100);

  const crashes = [];
  const watcher = watchCrashReports(dir, (name) => crashes.push([name, fs.readFileSync(path.join(dir, name), "utf8")]));
  t.after(() => {
    watcher.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  fs.readFileSync(oldReport);
  fs.appendFileSync(oldReport, "er");
  await delay(100);
  fs.rmSync(oldReport);
  await delay(500);
  assert.deepEqual(crashes, []);

  fs.writeFileSync(path.join(dir, "Crash new.txt"), "Unhandled exception: c0000005");
  await delay(500);
  assert.deepEqual(crashes, [["Crash new.txt", "Unhandled exception: c0000005"]]);
});

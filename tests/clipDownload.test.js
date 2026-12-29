import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createPauseGate, downloadFile } from "../electron/utils/clipDownload.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clipx-download-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function filesNamed(fileName) {
  return fs.readdirSync(dir).filter((name) => name.startsWith(fileName));
}

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("saves the file and reports progress up to 100%", async () => {
  const body = Buffer.alloc(256 * 1024, 7);
  const filePath = path.join(dir, "clip.mp4");
  const percents = [];
  await withServer((_req, res) => res.end(body), (url) =>
    downloadFile(url, filePath, { onProgress: (percent) => percents.push(percent) })
  );
  assert.deepEqual(fs.readFileSync(filePath), body);
  assert.equal(percents.at(-1), 100);
});

test("fails without creating a file when the server refuses", async () => {
  const filePath = path.join(dir, "refused.mp4");
  await withServer((_req, res) => {
    res.statusCode = 403;
    res.end();
  }, (url) => assert.rejects(downloadFile(url, filePath), /Download failed \(403\)/));
  assert.deepEqual(filesNamed("refused.mp4"), []);
});

test("refuses a file that isn't the expected one", async () => {
  const filePath = path.join(dir, "checked.zip");
  const body = Buffer.from("expected");
  const sha256 = createHash("sha256").update(body).digest("hex");
  await withServer((_req, res) => res.end("something else"), (url) => assert.rejects(downloadFile(url, filePath, { sha256 }), /corrupted/));
  assert.deepEqual(filesNamed("checked.zip"), []);
  await withServer((_req, res) => res.end(body), (url) => downloadFile(url, filePath, { sha256 }));
  assert.deepEqual(fs.readFileSync(filePath), body);
});

test("deletes the partial file when cancelled", async () => {
  const filePath = path.join(dir, "cancelled.mp4");
  const controller = new AbortController();
  await withServer((_req, res) => {
    res.writeHead(200, { "Content-Length": 1024 * 1024 });
    res.write(Buffer.alloc(64 * 1024));
  }, (url) => assert.rejects(downloadFile(url, filePath, { signal: controller.signal, onProgress: () => controller.abort() })));
  assert.equal(controller.signal.aborted, true);
  assert.deepEqual(filesNamed("cancelled.mp4"), []);
});

test("holds a paused download until it's resumed", async () => {
  const body = Buffer.alloc(1024 * 1024, 3);
  const filePath = path.join(dir, "paused.mp4");
  const gate = createPauseGate();
  const percents = [];
  gate.pause();
  await withServer((_req, res) => res.end(body), async (url) => {
    let finished = false;
    const download = downloadFile(url, filePath, { gate, onProgress: (percent) => percents.push(percent) })
      .then(() => { finished = true; });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(finished, false);
    assert.equal(percents.length, 1);
    gate.resume();
    await download;
  });
  assert.deepEqual(fs.readFileSync(filePath), body);
  assert.equal(percents.at(-1), 100);
});

test("cancelling a paused download deletes the partial file", async () => {
  const filePath = path.join(dir, "paused-cancelled.mp4");
  const controller = new AbortController();
  const gate = createPauseGate();
  gate.pause();
  await withServer((_req, res) => res.end(Buffer.alloc(1024 * 1024)), async (url) => {
    const download = downloadFile(url, filePath, { signal: controller.signal, gate });
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    gate.resume();
    await assert.rejects(download);
  });
  assert.deepEqual(filesNamed("paused-cancelled.mp4"), []);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { getDownloadDisposition, getDownloadFileName, getSasToken } from "../api-handlers/clips/azure.js";

process.env.AZURE_STORAGE_CONNECTION_STRING = `AccountName=test;AccountKey=${Buffer.from("test-key").toString("base64")}`;

function getHoursUntilExpiry(permissions) {
  const expiry = new URLSearchParams(getSasToken("user-1/clip.mp4", permissions)).get("se");
  return Math.round((Date.parse(expiry) - Date.now()) / 3_600_000);
}

test("upload URLs last 6 hours so slow uploads can finish", () => {
  assert.equal(getHoursUntilExpiry("w"), 6);
});

test("read URLs last 1 hour", () => {
  assert.equal(getHoursUntilExpiry("r"), 1);
});

test("download file names come from the title without characters Windows can't use", () => {
  assert.equal(getDownloadFileName('Ace: 1v5 "clutch"?', "user-1/abc-clip.mp4"), "Ace 1v5 clutch.mp4");
  assert.equal(getDownloadFileName("a/b\\c", "user-1/abc-clip.mkv"), "abc.mkv");
  assert.equal(getDownloadFileName("  ", "user-1/abc-clip"), "ClipX clip.mp4");
  assert.equal(getDownloadFileName("😀".repeat(150), "user-1/abc-clip.mp4"), `${"😀".repeat(100)}.mp4`);
});

test("download URLs tell the browser to save the file under its name", () => {
  const disposition = getDownloadDisposition("Café (final).mp4");
  assert.equal(disposition, "attachment; filename=\"Caf_ (final).mp4\"; filename*=UTF-8''Caf%C3%A9%20%28final%29.mp4");
  assert.equal(new URLSearchParams(getSasToken("user-1/clip.mp4", "r", "clips", disposition)).get("rscd"), disposition);
});

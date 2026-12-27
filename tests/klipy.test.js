import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { searchGifs } from "../electron/services/klipyService.js";

const realFetch = globalThis.fetch;
const realError = console.error;
const errors = [];
let requests = [];
let answer = null;

beforeEach(() => {
  requests = [];
  errors.length = 0;
  process.env.KLIPY_API_KEY = "secret-key";
  console.error = (...parts) => errors.push(parts.join(" "));
  globalThis.fetch = async (url) => {
    requests.push(new URL(url));
    return answer(url);
  };
});
after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

const respond = (body, status = 200) => () => new Response(JSON.stringify(body), { status });
const file = (name, width, height) => ({ webp: { url: `https://static.klipy.com/${name}.webp`, width, height } });

test("a search keeps KLIPY's order and links, and skips items without a picture", async () => {
  answer = respond({
    result: true,
    data: {
      data: [{ id: 2, title: "Hi", file: { hd: file("big", 400, 200), sm: file("small", 200, 100) } }, { type: "ad" }, { id: 1, title: "", file: { hd: file("other", 100, 100) } }],
      current_page: 2,
      has_next: true,
    },
  });
  assert.deepEqual(await searchGifs("  good game ", 2), {
    gifs: [
      { id: 2, name: "Hi", src: "https://static.klipy.com/big.webp", preview: "https://static.klipy.com/small.webp", ratio: 2 },
      { id: 1, name: "GIF", src: "https://static.klipy.com/other.webp", preview: "https://static.klipy.com/other.webp", ratio: 1 },
    ],
    nextPage: 3,
  });
  assert.equal(requests[0].pathname, "/api/v1/secret-key/gifs/search");
  assert.equal(requests[0].searchParams.get("q"), "good game");
  assert.equal(requests[0].searchParams.get("page"), "2");
});

test("an empty search shows what's trending", async () => {
  answer = respond({ result: true, data: { data: [], current_page: 1, has_next: false } });
  assert.deepEqual(await searchGifs(""), { gifs: [], nextPage: null });
  assert.equal(requests[0].pathname, "/api/v1/secret-key/gifs/trending");
});

test("a failed search explains itself without writing the key to the log", async () => {
  answer = respond({ result: false, errors: { message: ["Too many requests"] } }, 429);
  assert.match((await searchGifs("gg")).error, /Couldn't load GIFs/);
  answer = () => { throw new TypeError("fetch failed"); };
  assert.match((await searchGifs("gg")).error, /Couldn't load GIFs/);
  assert.match(errors[0], /429: Too many requests/);
  assert.ok(errors.every((line) => !line.includes("secret-key")));
});

const API_BASE = (process.env.VITE_DATABASE_URL || "https://clipx.bideshi.tech").replace(/\/+$/, "");
const KLIPY_BASE = "https://api.klipy.com/api/v1";
const MAX_QUERY_LENGTH = 100;
const PAGE_SIZE = 24;

let klipyKey = null;

async function getKlipyKey() {
  klipyKey ??= process.env.KLIPY_API_KEY || null;
  if (!klipyKey) {
    const response = await fetch(`${API_BASE}/api/keys`);
    klipyKey = (await response.json()).data?.klipyApiKey ?? null;
  }
  if (!klipyKey) {
    throw new Error("No KLIPY API key is set");
  }
  return klipyKey;
}

function toGif({ id, title, file }) {
  const full = file?.hd?.webp ?? file?.hd?.gif;
  const preview = file?.sm?.webp ?? file?.sm?.gif ?? full;
  return full?.url && full.width && full.height
    ? { id, name: title || "GIF", src: full.url, preview: preview.url, ratio: full.width / full.height }
    : null;
}

export async function searchGifs(query, page = 1) {
  const text = String(query ?? "").trim().slice(0, MAX_QUERY_LENGTH);
  const params = new URLSearchParams({
    page: String(Number.isInteger(page) && page > 0 ? page : 1),
    per_page: String(PAGE_SIZE),
    format_filter: "webp,gif",
    content_filter: "medium",
    ...(text && { q: text }),
  });

  try {
    const response = await fetch(`${KLIPY_BASE}/${encodeURIComponent(await getKlipyKey())}/gifs/${text ? "search" : "trending"}?${params}`);
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.result) {
      throw new Error(`KLIPY answered ${response.status}: ${[body?.errors?.message].flat().join(" ") || "no reason given"}`);
    }
    return { gifs: body.data.data.map(toGif).filter(Boolean), nextPage: body.data.has_next ? body.data.current_page + 1 : null };
  } catch (error) {
    console.error("ClipX: Failed to search GIFs:", error.message);
    return { error: "Couldn't load GIFs. Check your connection and try again in a moment." };
  }
}

import type { PresaleEventItem } from "@/app/api/prices/route";
import { consumeQuota } from "./quota";
import { extractTextPriceRange } from "./webEventSearch";

type PR = PresaleEventItem["priceRange"];

const unavailable = (): PR => ({
  minPrice: null,
  maxPrice: null,
  currency: "USD",
  source: "unavailable",
  verified: false,
  fetchedAt: new Date().toISOString(),
});

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 15000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: c.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

interface SeatGeekEvent {
  id: number;
  title: string;
  url: string;
  datetime_local?: string;
  venue?: { name?: string; city?: string; state?: string };
  stats?: { lowest_price?: number | null; highest_price?: number | null };
}

/** Official SeatGeek Platform API: real market lowest/highest price stats. */
export async function seatgeekLookup(
  query: string,
  state?: string
): Promise<PresaleEventItem[]> {
  const id = process.env.SEATGEEK_CLIENT_ID?.trim();
  if (!id || !(await consumeQuota("seatgeek")).ok) return [];
  try {
    const u = new URL("https://api.seatgeek.com/2/events");
    u.searchParams.set("client_id", id);
    u.searchParams.set("q", query);
    u.searchParams.set("per_page", "8");
    u.searchParams.set("sort", "datetime_local.asc");
    if (state && state !== "ALL") u.searchParams.set("venue.state", state);
    const res = await fetch(u.toString());
    if (!res.ok) return [];
    const data = (await res.json()) as { events?: SeatGeekEvent[] };
    return (data.events || []).map((e) => {
      const lo = e.stats?.lowest_price ?? null;
      const hi = e.stats?.highest_price ?? lo;
      return {
        id: `sg-${e.id}`,
        name: e.title,
        url: e.url,
        date: e.datetime_local?.slice(0, 10) || null,
        venue: e.venue?.name || null,
        city: e.venue?.city || null,
        state: e.venue?.state || null,
        priceRange:
          lo && lo > 0
            ? {
                minPrice: lo,
                maxPrice: hi && hi >= lo ? hi : lo,
                currency: "USD",
                source: "seatgeek_market",
                verified: false,
                fetchedAt: new Date().toISOString(),
              }
            : unavailable(),
      };
    });
  } catch {
    return [];
  }
}

/** Tavily: returns extracted page text for sites that block direct fetching; mine it for prices. */
export async function tavilyPriceLookup(ev: PresaleEventItem): Promise<PR | null> {
  const key = process.env.TAVILY_API_KEY?.trim();
  if (!key || !(await consumeQuota("tavily")).ok) return null;
  try {
    const q = `${ev.name} ${ev.venue || ""} ${ev.city || ""} ticket price`.replace(/\s+/g, " ").trim();
    const data = (await post(
      "https://api.tavily.com/search",
      { Authorization: `Bearer ${key}` },
      { query: q, search_depth: "basic", max_results: 6, include_raw_content: true }
    )) as { results?: Array<{ url?: string; content?: string; raw_content?: string }> };

    for (const r of data.results || []) {
      const text = `${r.content || ""} ${(r.raw_content || "").slice(0, 20000)}`;
      const p = extractTextPriceRange(text);
      if (p.minPrice !== null) {
        return {
          minPrice: p.minPrice,
          maxPrice: p.maxPrice,
          currency: "USD",
          source: "web_page_text",
          verified: false,
          fetchedAt: new Date().toISOString(),
        };
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** Fill missing prices: SeatGeek stats first (structured), then Tavily page text. Caps quota use per request. */
export async function enrichPrices(
  events: PresaleEventItem[],
  maxLookups = 4
): Promise<PresaleEventItem[]> {
  let used = 0;
  const out: PresaleEventItem[] = [];
  for (const ev of events) {
    if (ev.priceRange.minPrice !== null || used >= maxLookups) {
      out.push(ev);
      continue;
    }
    used++;
    let pr: PR | null = null;
    const sg = await seatgeekLookup(ev.name);
    const hit = sg.find((s) => s.priceRange.minPrice !== null);
    if (hit) pr = hit.priceRange;
    if (!pr) pr = await tavilyPriceLookup(ev);
    out.push(pr ? { ...ev, priceRange: pr } : ev);
  }
  return out;
}

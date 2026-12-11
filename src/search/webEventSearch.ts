import * as cheerio from "cheerio";
import type { PresaleEventItem } from "@/app/api/prices/route";
import { renderWithBrowser } from "@/scraper/browserSession";
import { consumeQuota, queryCache } from "./quota";
import { enrichPrices, seatgeekLookup } from "./priceSources";

const GATED_RESELLERS = [
  "ticketmaster.",
  "vividseats.",
  "stubhub.",
  "axs.com",
  "seatgeek.com",
];

function isGatedReseller(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return GATED_RESELLERS.some((d) => host.includes(d));
  } catch {
    return false;
  }
}

const BLOCKED_DOMAINS = [
  "facebook.com",
  "instagram.com",
  "twitter.com",
  "x.com",
  "tiktok.com",
  "youtube.com",
  "pinterest.com",
  "linkedin.com",
  "reddit.com",
];

function isValidEventUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (!["http:", "https:"].includes(u.protocol)) return false;
    const host = u.hostname.toLowerCase();
    return !BLOCKED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string") {
    const n = Number.parseFloat(v.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function extractTextPriceRange(text: string): { minPrice: number | null; maxPrice: number | null } {
  const rangeMatch = text.match(/\$\s*(\d{2,4}(?:\.\d{2})?)\s*(?:-|–|—|to)\s*\$\s*(\d{2,4}(?:\.\d{2})?)/i);
  if (rangeMatch) {
    const a = Number.parseFloat(rangeMatch[1]);
    const b = Number.parseFloat(rangeMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b >= a) {
      return { minPrice: a, maxPrice: b };
    }
  }
  const singleMatch = text.match(/(?:from|starting at|tickets?|price)\s*\$\s*(\d{2,4}(?:\.\d{2})?)/i);
  if (singleMatch) {
    const a = Number.parseFloat(singleMatch[1]);
    if (Number.isFinite(a) && a > 0) {
      return { minPrice: a, maxPrice: a };
    }
  }
  return { minPrice: null, maxPrice: null };
}

function parseHtmlToEvent(html: string, finalUrl: string, now: string): PresaleEventItem {
  const $ = cheerio.load(html);

  let eventName = $("title").first().text().trim() || new URL(finalUrl).hostname;
  let date: string | null = null;
  let venue: string | null = null;
  let city: string | null = null;
  let state: string | null = null;
  let minPrice: number | null = null;
  let maxPrice: number | null = null;
  let currency = "USD";
  let source = "unavailable";

  // 1. Try schema.org/Event JSON-LD
  const ldScripts = $('script[type="application/ld+json"]').toArray();
  for (const el of ldScripts) {
    try {
      const raw = $(el).html();
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : parsed["@graph"] ? parsed["@graph"] : [parsed];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const type = String(item["@type"] || "");
        if (!/Event/i.test(type)) continue;

        if (item.name) eventName = String(item.name);
        if (item.startDate) date = String(item.startDate).slice(0, 10);
        if (item.location && typeof item.location === "object") {
          venue = item.location.name ? String(item.location.name) : venue;
          const addr = item.location.address;
          if (addr && typeof addr === "object") {
            city = addr.addressLocality ? String(addr.addressLocality) : city;
            state = addr.addressRegion ? String(addr.addressRegion) : state;
          }
        }

        const offers = Array.isArray(item.offers) ? item.offers[0] : item.offers;
        if (offers && typeof offers === "object") {
          const low = toNum(offers.lowPrice ?? offers.price);
          const high = toNum(offers.highPrice ?? offers.price ?? low);
          if (low !== null) {
            minPrice = low;
            maxPrice = high !== null && high >= low ? high : low;
            if (offers.priceCurrency) currency = String(offers.priceCurrency);
            source = "venue_json_ld";
          }
        }
        break;
      }
    } catch {
      /* ignore malformed JSON-LD */
    }
  }

  // 2. Fallback to visible text price-range regex
  if (minPrice === null) {
    const bodyText = $("body").text().replace(/\s+/g, " ");
    const textPrices = extractTextPriceRange(bodyText);
    if (textPrices.minPrice !== null) {
      minPrice = textPrices.minPrice;
      maxPrice = textPrices.maxPrice;
      source = "venue_text_parse";
    }
  }

  return {
    id: Buffer.from(finalUrl).toString("base64url").slice(0, 24),
    name: eventName.slice(0, 140),
    url: finalUrl,
    date,
    venue: venue || new URL(finalUrl).hostname,
    city,
    state,
    priceRange: {
      minPrice,
      maxPrice,
      currency,
      source,
      verified: false,
      fetchedAt: now,
    },
  };
}

export async function extractEventFromUrl(url: string): Promise<PresaleEventItem | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const now = new Date().toISOString();

  let event: PresaleEventItem | null = null;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: controller.signal,
    });
    if (res.ok) {
      const html = await res.text();
      event = parseHtmlToEvent(html, res.url || url, now);
    }
  } catch {
    /* fall through to browser fallback if eligible */
  } finally {
    clearTimeout(timer);
  }

  // Headless browser fallback for JS-rendered venue/promoter pages when fetch found no price
  if ((!event || event.priceRange.minPrice === null) && !isGatedReseller(url)) {
    try {
      const rendered = await renderWithBrowser(url);
      if (rendered.status > 0 && rendered.status < 400 && rendered.html) {
        const browserEvent = parseHtmlToEvent(rendered.html, url, now);
        if (browserEvent.priceRange.minPrice !== null || !event) {
          event = browserEvent;
        }
      }
    } catch {
      /* ignore browser fallback errors */
    }
  }

  return event;
}


export interface WebSearchOutcome {
  events: PresaleEventItem[];
  notes: string[];
}

const SEARCH_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Official search APIs first (SerpAPI, Brave); DuckDuckGo HTML is best-effort only. */
async function findCandidateUrls(query: string): Promise<{ urls: string[]; notes: string[] }> {
  const notes: string[] = [];
  const clean = (arr: string[]) =>
    Array.from(new Set(arr.filter(isValidEventUrl))).slice(0, 8);

  const cached = queryCache.get(query);
  if (cached) return { urls: cached, notes };
  const done = (urls: string[]) => {
    queryCache.set(query, urls);
    return { urls, notes };
  };

  const serp = process.env.SERPAPI_KEY?.trim();
  if (serp) {
    const q = await consumeQuota("serpapi");
    if (!q.ok) notes.push(q.reason!);
    else
      try {
        const data = (await getJson(
          `https://serpapi.com/search.json?engine=google&num=10&q=${encodeURIComponent(query)}&api_key=${serp}`
        )) as { organic_results?: Array<{ link?: string }> };
        const urls = clean((data.organic_results || []).map((r) => r.link || ""));
        if (urls.length) return done(urls);
        notes.push("SerpAPI returned no usable links.");
      } catch (e) {
        notes.push(`SerpAPI failed: ${e instanceof Error ? e.message : "error"}.`);
      }
  }

  const lang = process.env.LANGSEARCH_API_KEY?.trim();
  if (lang) {
    const q = await consumeQuota("langsearch");
    if (!q.ok) notes.push(q.reason!);
    else
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        const res = await fetch("https://api.langsearch.com/v1/web-search", {
          method: "POST",
          headers: { Authorization: `Bearer ${lang}`, "Content-Type": "application/json" },
          body: JSON.stringify({ query, count: 10, summary: false }),
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          data?: { webPages?: { value?: Array<{ url?: string }> } };
        };
        const urls = clean((data.data?.webPages?.value || []).map((r) => r.url || ""));
        if (urls.length) return done(urls);
        notes.push("LangSearch returned no usable links.");
      } catch (e) {
        notes.push(`LangSearch failed: ${e instanceof Error ? e.message : "error"}.`);
      }
  }

  const brave = process.env.BRAVE_API_KEY?.trim();
  if (brave && (await consumeQuota("brave")).ok) {
    try {
      const data = (await getJson(
        `https://api.search.brave.com/res/v1/web/search?count=10&q=${encodeURIComponent(query)}`,
        { "X-Subscription-Token": brave, Accept: "application/json" }
      )) as { web?: { results?: Array<{ url?: string }> } };
      const urls = clean((data.web?.results || []).map((r) => r.url || ""));
      if (urls.length) return done(urls);
      notes.push("Brave Search returned no usable links.");
    } catch (e) {
      notes.push(`Brave Search failed: ${e instanceof Error ? e.message : "error"}.`);
    }
  }

  // Best-effort DuckDuckGo HTML. It serves a bot challenge (HTTP 202) to scripts; we do not bypass it.
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: { "User-Agent": SEARCH_UA },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    const html = await res.text();
    const $ = cheerio.load(html);
    const found: string[] = [];
    $("a.result__a").each((_, el) => {
      const href = $(el).attr("href") || "";
      try {
        const uddg = new URL(href, "https://duckduckgo.com").searchParams.get("uddg");
        found.push(uddg ? decodeURIComponent(uddg) : href);
      } catch {
        found.push(href);
      }
    });
    const urls = clean(found);
    if (urls.length) return { urls, notes };
    notes.push(
      res.status === 202
        ? "DuckDuckGo blocked the automated query (anti-bot challenge)."
        : "DuckDuckGo returned no results."
    );
  } catch (e) {
    notes.push(`DuckDuckGo unreachable: ${e instanceof Error ? e.message : "error"}.`);
  }

  notes.push(
    "Set TICKETMASTER_API_KEY (free), SERPAPI_KEY or BRAVE_API_KEY for reliable event search, or paste an event URL in Direct Endpoint Lookup."
  );
  return { urls: [], notes };
}

export async function searchWebEvents(params: {
  keyword: string;
  stateCode?: string;
  city?: string;
  category?: string;
}): Promise<WebSearchOutcome> {
  const query = [
    params.keyword ? `"${params.keyword}"` : "concert",
    params.city || "",
    params.stateCode && params.stateCode !== "ALL" ? params.stateCode : "",
    params.category && params.category !== "All" ? params.category : "",
    "event tickets price",
  ]
    .filter(Boolean)
    .join(" ");

  const { urls, notes } = await findCandidateUrls(query);
  const sg = await seatgeekLookup(params.keyword || "", params.stateCode);
  if (urls.length === 0) return { events: sg, notes: sg.length ? [] : notes };

  const settled = await Promise.allSettled(urls.map((u) => extractEventFromUrl(u)));
  let events = settled
    .map((r) => (r.status === "fulfilled" ? r.value : null))
    .filter((e): e is PresaleEventItem => e !== null);
  events = await enrichPrices(events);
  const seen = new Set(events.map((e) => e.name.toLowerCase()));
  events = [...sg.filter((e) => !seen.has(e.name.toLowerCase())), ...events];
  if (events.length === 0) notes.push("Found pages but none could be fetched/parsed.");
  return { events, notes };
}


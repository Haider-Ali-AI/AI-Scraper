import * as cheerio from "cheerio";
import { CACHE_TTL_MS, isObscuraEnabled, isTmInventoryApiEnabled } from "./config";
import { fetchTicketmasterPriceViaApify } from "./apifyTicketmaster";
import { renderPageWithObscura } from "./obscuraRenderer";
import type { PriceRangeResult, PriceSource } from "./types";

const cache = new Map<string, { at: number; result: PriceRangeResult }>();

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string") {
    const n = Number.parseFloat(v.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function venueJsonLd(html: string): Omit<PriceRangeResult, "source" | "verified" | "fetchedAt"> | null {
  const $ = cheerio.load(html);
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    try {
      const raw = $(el).html();
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : parsed["@graph"] ? parsed["@graph"] : [parsed];
      for (const item of items) {
        if (!item || typeof item !== "object" || !/Event/i.test(String(item["@type"] || ""))) continue;
        const offers = Array.isArray(item.offers) ? item.offers[0] : item.offers;
        if (!offers || typeof offers !== "object") continue;
        const low = toNum(offers.lowPrice ?? offers.price);
        const high = toNum(offers.highPrice ?? offers.price ?? low);
        if (low !== null) {
          return {
            minPrice: low,
            maxPrice: high !== null && high >= low ? high : low,
            currency: offers.priceCurrency ? String(offers.priceCurrency) : "USD",
          };
        }
      }
    } catch {
      /* ignore malformed JSON-LD */
    }
  }
  return null;
}

export function venueTextFallback(html: string): Omit<PriceRangeResult, "source" | "verified" | "fetchedAt"> | null {
  const $ = cheerio.load(html);
  const text = $("body").text().replace(/\s+/g, " ");
  const rangeMatch = text.match(/\$\s*(\d{2,4}(?:\.\d{2})?)\s*(?:-|–|—|to)\s*\$\s*(\d{2,4}(?:\.\d{2})?)/i);
  if (rangeMatch) {
    const a = Number.parseFloat(rangeMatch[1]);
    const b = Number.parseFloat(rangeMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b >= a) {
      return { minPrice: a, maxPrice: b, currency: "USD" };
    }
  }
  const singleMatch = text.match(/(?:from|starting at|tickets?|price)\s*\$\s*(\d{2,4}(?:\.\d{2})?)/i);
  if (singleMatch) {
    const a = Number.parseFloat(singleMatch[1]);
    if (Number.isFinite(a) && a > 0) {
      return { minPrice: a, maxPrice: a, currency: "USD" };
    }
  }
  return null;
}

function parseVenueHtml(
  html: string,
  overrideSource?: PriceSource
): PriceRangeResult | null {
  const now = new Date().toISOString();
  const ld = venueJsonLd(html);
  if (ld) {
    return { ...ld, source: overrideSource ?? "venue_json_ld", verified: false, fetchedAt: now };
  }
  const txt = venueTextFallback(html);
  if (txt) {
    return { ...txt, source: overrideSource ?? "venue_text_parse", verified: false, fetchedAt: now };
  }
  return null;
}

export async function resolveEventPriceRange(
  eventId: string,
  venueEventUrl?: string | null
): Promise<PriceRangeResult> {
  const cacheKey = `${eventId}:${venueEventUrl || ""}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.result;
  }

  const save = (result: PriceRangeResult) => {
    cache.set(cacheKey, { at: Date.now(), result });
    return result;
  };

  // Tier 1: Ticketmaster Inventory Status API (when approved & enabled)
  if (isTmInventoryApiEnabled() && process.env.TICKETMASTER_API_KEY?.trim() && eventId) {
    try {
      const u = new URL(`https://app.ticketmaster.com/discovery/v2/events/${encodeURIComponent(eventId)}.json`);
      u.searchParams.set("apikey", process.env.TICKETMASTER_API_KEY.trim());
      const res = await fetch(u.toString());
      if (res.ok) {
        const ev = (await res.json()) as { priceRanges?: Array<{ min?: number; max?: number; currency?: string }> };
        const pr = ev.priceRanges?.[0];
        if (typeof pr?.min === "number" && pr.min > 0) {
          return save({
            minPrice: pr.min,
            maxPrice: typeof pr.max === "number" && pr.max > 0 ? pr.max : pr.min,
            currency: pr.currency || "USD",
            source: "ticketmaster_inventory_api",
            verified: true,
            fetchedAt: new Date().toISOString(),
          });
        }
      }
    } catch {
      /* fall through to venue tiers */
    }
  }

  // Tier 1.5: Apify Live Ticketmaster Scraper
  if (
    process.env.APIFY_TOKEN?.trim() &&
    venueEventUrl &&
    /ticketmaster\.com/i.test(venueEventUrl)
  ) {
    const apifyResult = await fetchTicketmasterPriceViaApify(venueEventUrl);
    if (apifyResult) {
      return save({
        minPrice: apifyResult.minPrice,
        maxPrice: apifyResult.maxPrice,
        currency: apifyResult.currency,
        source: "apify_ticketmaster",
        verified: true,
        fetchedAt: new Date().toISOString(),
      });
    }
  }

  // Tiers 2 & 3: Static HTML fetch -> JSON-LD + visible text regex
  if (venueEventUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(venueEventUrl, {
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
        const parsed = parseVenueHtml(html);
        if (parsed) return save(parsed);
      }
    } catch {
      /* fall through to Tier 3.5 */
    } finally {
      clearTimeout(timer);
    }

    // Tier 3.5: Obscura JS-Rendered Fallback
    if (isObscuraEnabled()) {
      const renderedHtml = await renderPageWithObscura(venueEventUrl);
      if (renderedHtml) {
        const parsed = parseVenueHtml(renderedHtml, "obscura_js_render");
        if (parsed) return save(parsed);
      }
    }
  }

  return save({
    minPrice: null,
    maxPrice: null,
    currency: "USD",
    source: "unavailable",
    verified: false,
    fetchedAt: new Date().toISOString(),
  });
}


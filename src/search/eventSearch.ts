import { parseTicketmasterWebUrl } from "@/lib/scraper/ticketmasterApiAdapter";
import { extractEventFromUrl, searchWebEvents } from "./webEventSearch";
import type { PresaleEventItem } from "@/app/api/prices/route";

interface TmDiscoveryEvent {
  id: string;
  name: string;
  url?: string;
  dates?: { start?: { localDate?: string } };
  priceRanges?: Array<{ min?: number; max?: number; currency?: string }>;
  _embedded?: {
    venues?: Array<{
      name?: string;
      city?: { name?: string };
      state?: { stateCode?: string; name?: string };
    }>;
  };
}

function mapTmEvent(ev: TmDiscoveryEvent, inventoryEnabled: boolean): PresaleEventItem {
  const venueObj = ev._embedded?.venues?.[0];
  const pr = ev.priceRanges?.[0];
  const hasPrice = typeof pr?.min === "number" && pr.min > 0;
  const now = new Date().toISOString();

  return {
    id: ev.id,
    name: ev.name,
    url: ev.url || `https://www.ticketmaster.com/event/${ev.id}`,
    date: ev.dates?.start?.localDate || null,
    venue: venueObj?.name || null,
    city: venueObj?.city?.name || null,
    state: venueObj?.state?.stateCode || venueObj?.state?.name || null,
    priceRange: hasPrice
      ? {
          minPrice: pr!.min!,
          maxPrice: typeof pr?.max === "number" && pr.max > 0 ? pr.max : pr!.min!,
          currency: pr?.currency || "USD",
          source: inventoryEnabled ? "ticketmaster_inventory_api" : "venue_json_ld",
          verified: inventoryEnabled,
          fetchedAt: now,
        }
      : {
          minPrice: null,
          maxPrice: null,
          currency: "USD",
          source: "unavailable",
          verified: false,
          fetchedAt: now,
        },
  };
}

export async function searchEvents(
  params: { keyword: string; stateCode?: string; city?: string; category?: string },
  options: { apiKey?: string; inventoryEnabled: boolean }
): Promise<{ events: PresaleEventItem[]; notes: string[] }> {
  if (options.apiKey) {
    try {
      const tmSearch = new URL("https://app.ticketmaster.com/discovery/v2/events.json");
      tmSearch.searchParams.set("apikey", options.apiKey);
      tmSearch.searchParams.set("countryCode", "US");
      tmSearch.searchParams.set("size", "20");
      tmSearch.searchParams.set("sort", "date,asc");
      if (params.keyword) tmSearch.searchParams.set("keyword", params.keyword);
      if (params.stateCode && params.stateCode !== "ALL") tmSearch.searchParams.set("stateCode", params.stateCode);
      if (params.city) tmSearch.searchParams.set("city", params.city);
      if (params.category && params.category !== "All") {
        tmSearch.searchParams.set("classificationName", params.category);
      }

      const res = await fetch(tmSearch.toString(), { next: { revalidate: 3600 } });
      if (res.ok) {
        const data = (await res.json()) as { _embedded?: { events?: TmDiscoveryEvent[] } };
        const events = (data._embedded?.events || []).map((ev) =>
          mapTmEvent(ev, options.inventoryEnabled)
        );
        if (events.length > 0) return { events, notes: [] };
      }
    } catch {
      /* fall through to open-web search */
    }
  }

  return searchWebEvents(params);
}

export async function lookupEvent(
  params: { eventId?: string; url?: string },
  options: { apiKey?: string; inventoryEnabled: boolean }
): Promise<PresaleEventItem[]> {
  const { eventId, url } = params;

  // Direct public URL without Ticketmaster API key or non-Ticketmaster URL
  if (url && (!options.apiKey || !/ticketmaster\./i.test(url))) {
    const item = await extractEventFromUrl(url);
    return item ? [item] : [];
  }

  let tmId = eventId || "";
  if (!tmId && url) {
    try {
      tmId = parseTicketmasterWebUrl(url).eventId || "";
    } catch {
      tmId = "";
    }
  }

  if (tmId && options.apiKey) {
    try {
      const tmUrl = new URL(`https://app.ticketmaster.com/discovery/v2/events/${encodeURIComponent(tmId)}.json`);
      tmUrl.searchParams.set("apikey", options.apiKey);
      const res = await fetch(tmUrl.toString(), { next: { revalidate: 3600 } });
      if (res.ok) {
        const ev = (await res.json()) as TmDiscoveryEvent;
        return [mapTmEvent(ev, options.inventoryEnabled)];
      }
    } catch {
      /* fall through */
    }
  }

  if (url) {
    const item = await extractEventFromUrl(url);
    return item ? [item] : [];
  }

  return [];
}


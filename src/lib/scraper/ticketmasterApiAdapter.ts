import { FetchedPage } from "../types";

const TM_HOST_REGEX = /(^|\.)ticketmaster\.(com|ca|co\.uk|ie|com\.au|co\.nz|de|nl|be|es|fr|it|mx|ae|sg)$/i;

const STOP_WORDS = new Set([
  "tickets",
  "ticket",
  "tour",
  "presents",
  "live",
]);

export function isTicketmasterWebUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.hostname.toLowerCase() === "app.ticketmaster.com") {
      return false; // Already a Discovery API URL
    }
    return TM_HOST_REGEX.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function parseTicketmasterWebUrl(rawUrl: string): {
  eventId: string | null;
  keyword: string | null;
  localDate: string | null;
  countryCode: string | null;
} {
  const parsed = new URL(rawUrl.trim());
  const host = parsed.hostname.toLowerCase();

  let countryCode: string | null = null;
  if (host.endsWith(".co.uk")) countryCode = "GB";
  else if (host.endsWith(".ca")) countryCode = "CA";
  else if (host.endsWith(".ie")) countryCode = "IE";
  else if (host.endsWith(".com.au")) countryCode = "AU";
  else if (host.endsWith(".co.nz")) countryCode = "NZ";
  else if (host.endsWith(".de")) countryCode = "DE";
  else if (host.endsWith(".nl")) countryCode = "NL";
  else if (host.endsWith(".mx")) countryCode = "MX";

  const parts = parsed.pathname.split("/").filter(Boolean);
  const eventIdx = parts.findIndex((p) => p.toLowerCase() === "event");
  const artistIdx = parts.findIndex((p) => p.toLowerCase() === "artist");

  const eventId =
    eventIdx >= 0 && parts[eventIdx + 1] ? parts[eventIdx + 1] : null;

  let rawSlug: string | null = null;
  if (eventIdx > 0) {
    rawSlug = decodeURIComponent(parts[eventIdx - 1]);
  } else if (artistIdx > 0) {
    rawSlug = decodeURIComponent(parts[artistIdx - 1]);
  } else if (parts.length > 0 && eventIdx === -1) {
    rawSlug = decodeURIComponent(parts[0]);
  }

  let localDate: string | null = null;
  let keyword: string | null = null;

  if (rawSlug) {
    // Match MM-DD-YYYY or YYYY-MM-DD in Ticketmaster event slugs
    const mdy = rawSlug.match(/\b(\d{2})-(\d{2})-(\d{4})\b/);
    const ymd = rawSlug.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (ymd) {
      localDate = `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
    } else if (mdy) {
      localDate = `${mdy[3]}-${mdy[1]}-${mdy[2]}`;
    }

    const words = rawSlug
      .replace(/\b(\d{2}-\d{2}-\d{4}|\d{4}-\d{2}-\d{2})\b/g, "")
      .split(/[-_\s]+/)
      .map((w) => w.trim())
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w.toLowerCase()));

    // Keep the first ~5 words (usually artist / event title before trailing state/city noise)
    if (words.length > 0) {
      keyword = words.slice(0, 5).join(" ");
    }
  }

  const qParam = parsed.searchParams.get("q") || parsed.searchParams.get("keyword");
  if (!keyword && qParam) {
    keyword = qParam.trim();
  }

  return { eventId, keyword, localDate, countryCode };
}

function summarizeDiscoveryEvent(ev: Record<string, unknown>): Record<string, unknown> {
  const dates = ev.dates as
    | {
        start?: { localDate?: string; localTime?: string; dateTime?: string };
        status?: { code?: string };
      }
    | undefined;
  const sales = ev.sales as
    | { public?: { startDateTime?: string; endDateTime?: string } }
    | undefined;
  const cls = Array.isArray(ev.classifications)
    ? (ev.classifications[0] as {
        segment?: { name?: string };
        genre?: { name?: string };
        subGenre?: { name?: string };
      })
    : undefined;
  const embedded = ev._embedded as
    | {
        venues?: Array<Record<string, unknown>>;
        attractions?: Array<Record<string, unknown>>;
      }
    | undefined;
  const venue = embedded?.venues?.[0];
  const city = (venue?.city as { name?: string } | undefined)?.name ?? null;
  const state = (venue?.state as { name?: string; stateCode?: string } | undefined);
  const country = (venue?.country as { name?: string; countryCode?: string } | undefined);
  const attractions = (embedded?.attractions || [])
    .map((a) => (typeof a.name === "string" ? a.name : null))
    .filter(Boolean);

  return {
    id: ev.id ?? null,
    name: ev.name ?? null,
    url: ev.url ?? null,
    date: dates?.start?.localDate ?? null,
    time: dates?.start?.localTime ?? null,
    status: dates?.status?.code ?? null,
    startSaleDate: sales?.public?.startDateTime ?? null,
    endSaleDate: sales?.public?.endDateTime ?? null,
    category: cls?.segment?.name ?? null,
    genre: cls?.genre?.name ?? null,
    subGenre: cls?.subGenre?.name ?? null,
    attractions,
    venue: venue?.name ?? null,
    city,
    state: state?.stateCode || state?.name || null,
    country: country?.countryCode || country?.name || null,
    priceRanges: Array.isArray(ev.priceRanges) ? ev.priceRanges : null,
    ticketLimit: (ev.ticketLimit as { info?: string } | undefined)?.info ?? null,
    pleaseNote: ev.pleaseNote ?? ev.info ?? null,
    seatmapUrl: (ev.seatmap as { staticUrl?: string } | undefined)?.staticUrl ?? null,
  };
}

/**
 * Fetches official event data via the sanctioned Ticketmaster Discovery API v2
 * instead of scraping bot-gated Ticketmaster HTML pages.
 */
export async function fetchViaTicketmasterDiscoveryApi(
  webUrl: string,
  apiKey: string
): Promise<FetchedPage | null> {
  const start = Date.now();
  const info = parseTicketmasterWebUrl(webUrl);

  let events: Array<Record<string, unknown>> = [];

  // 1. Direct event ID lookup in Discovery API v2
  if (info.eventId) {
    const directRes = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events/${encodeURIComponent(
        info.eventId
      )}.json?apikey=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(10000) }
    );

    if (directRes.status === 401 || directRes.status === 403) {
      throw new Error(
        `Ticketmaster Discovery API rejected TICKETMASTER_API_KEY (HTTP ${directRes.status}). Check your Consumer Key.`
      );
    }

    if (directRes.ok) {
      const ev = (await directRes.json()) as Record<string, unknown>;
      if (ev && typeof ev.name === "string") {
        events = [ev];
      }
    }
  }

  // 2. Keyword + date search fallback (handles host hex IDs, artist URLs, and search URLs)
  if (events.length === 0 && info.keyword) {
    const params = new URLSearchParams({
      apikey: apiKey,
      keyword: info.keyword,
      size: "8",
    });
    if (info.countryCode) params.set("countryCode", info.countryCode);
    if (info.localDate) {
      params.set("startDateTime", `${info.localDate}T00:00:00Z`);
    }

    const searchRes = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events.json?${params.toString()}`,
      { signal: AbortSignal.timeout(10000) }
    );

    if (searchRes.status === 401 || searchRes.status === 403) {
      throw new Error(
        `Ticketmaster Discovery API rejected TICKETMASTER_API_KEY (HTTP ${searchRes.status}). Check your Consumer Key.`
      );
    }

    if (searchRes.ok) {
      const body = (await searchRes.json()) as {
        _embedded?: { events?: Array<Record<string, unknown>> };
      };
      if (Array.isArray(body._embedded?.events) && body._embedded!.events.length > 0) {
        events = body._embedded!.events;
      }
    }

    // Retry without strict startDateTime if date filter yielded 0 matches
    if (events.length === 0 && info.localDate) {
      params.delete("startDateTime");
      const broadRes = await fetch(
        `https://app.ticketmaster.com/discovery/v2/events.json?${params.toString()}`,
        { signal: AbortSignal.timeout(10000) }
      );
      if (broadRes.ok) {
        const body = (await broadRes.json()) as {
          _embedded?: { events?: Array<Record<string, unknown>> };
        };
        if (Array.isArray(body._embedded?.events)) {
          events = body._embedded!.events;
        }
      }
    }
  }

  if (events.length === 0) {
    return null;
  }

  const normalized = events.map(summarizeDiscoveryEvent);
  const primary = normalized[0];
  const jsonText = JSON.stringify(normalized, null, 2);

  return {
    url: webUrl,
    finalUrl: typeof primary.url === "string" ? primary.url : webUrl,
    statusCode: 200,
    contentType: "application/json",
    engineUsed: "api",
    escalatedToBrowser: false,
    detectedStack: ["Ticketmaster Discovery API v2"],
    title: typeof primary.name === "string" ? primary.name : "Ticketmaster Event",
    description: `Official Ticketmaster Discovery API v2 response (${normalized.length} event(s))`,
    textContent: jsonText.slice(0, 40000),
    tables: [],
    structuredData: events.slice(0, 5),
    rawJson: normalized,
    linksCount: normalized.length,
    fetchDurationMs: Date.now() - start,
    blocked: false,
  };
}

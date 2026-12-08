import {
  AIProviderType,
  ExtractedRecord,
  FetchedPage,
  PriceRangeResolution,
} from "../types";
import { resolveActiveAIProvider } from "./aiExtractor";

interface EventSignals {
  name: string | null;
  venue: string | null;
  city: string | null;
  country: string | null;
  category: string | null;
  genre: string | null;
  date: string | null;
  currency: string;
  tmEventId: string | null;
  sourceDomain: string;
  hasEventContext: boolean;
}

const JUNK_TITLES =
  /^(access denied|just a moment|attention required|pardon the interruption|404|not found|error|example domain|ticketmaster|untitled page|robot|captcha|blocked)$/i;

const KNOWN_CITIES = [
  "new york",
  "manhattan",
  "brooklyn",
  "los angeles",
  "inglewood",
  "san francisco",
  "las vegas",
  "london",
  "miami",
  "miami gardens",
  "chicago",
  "boston",
  "toronto",
  "sydney",
  "dallas",
  "arlington",
  "houston",
  "atlanta",
  "seattle",
  "denver",
  "austin",
  "nashville",
  "philadelphia",
  "phoenix",
  "manchester",
  "dublin",
  "paris",
  "berlin",
  "amsterdam",
  "melbourne",
  "vancouver",
  "montreal",
  "orlando",
  "tampa",
  "detroit",
  "minneapolis",
  "charlotte",
  "san diego",
  "washington",
];

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string") {
    const cleaned = v.replace(/[^0-9.]/g, "");
    const parsed = Number.parseFloat(cleaned);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function formatRange(min: number, max: number, currency: string): string {
  const sym =
    currency === "USD"
      ? "$"
      : currency === "EUR"
        ? "€"
        : currency === "GBP"
          ? "£"
          : `${currency} `;
  if (Math.round(min) === Math.round(max)) {
    return `${sym}${Math.round(min).toLocaleString()}`;
  }
  return `${sym}${Math.round(min).toLocaleString()} - ${sym}${Math.round(max).toLocaleString()}`;
}

function isValidEntityName(name: string | null | undefined): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  if (trimmed.length < 3) return false;
  if (JUNK_TITLES.test(trimmed)) return false;
  return true;
}

/**
 * Stage 1: Inspect JSON-LD (Schema.org Event / Product / AggregateOffer) and embedded hydration JSON
 */
function extractFromStructuredData(
  structuredData: unknown[]
): PriceRangeResolution | null {
  const prices: number[] = [];
  const state: { currency: string; sourceKind: "direct-jsonld" | "direct-api" } = {
    currency: "USD",
    sourceKind: "direct-jsonld",
  };

  function walk(node: unknown, depth = 0): void {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 50)) walk(item, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    const obj = node as Record<string, unknown>;

    if (typeof obj.priceCurrency === "string" && obj.priceCurrency.trim()) {
      state.currency = obj.priceCurrency.trim().toUpperCase().slice(0, 3);
    } else if (typeof obj.currency === "string" && obj.currency.trim()) {
      state.currency = obj.currency.trim().toUpperCase().slice(0, 3);
    }

    const low = toNum(obj.lowPrice) ?? toNum(obj.minPrice) ?? toNum(obj.min);
    const high = toNum(obj.highPrice) ?? toNum(obj.maxPrice) ?? toNum(obj.max);
    const single = toNum(obj.price);

    if (low !== null) prices.push(low);
    if (high !== null) prices.push(high);
    if (single !== null && low === null && high === null) prices.push(single);

    if (Array.isArray(obj.priceRanges) && obj.priceRanges.length > 0) {
      state.sourceKind = "direct-api";
      for (const pr of obj.priceRanges) {
        if (pr && typeof pr === "object") {
          const pObj = pr as Record<string, unknown>;
          if (typeof pObj.currency === "string") state.currency = pObj.currency;
          const pMin = toNum(pObj.min);
          const pMax = toNum(pObj.max);
          if (pMin !== null) prices.push(pMin);
          if (pMax !== null) prices.push(pMax);
        }
      }
    }

    for (const [k, v] of Object.entries(obj)) {
      if (
        k === "offers" ||
        k === "priceRanges" ||
        k === "stats" ||
        k === "_embedded" ||
        k === "events" ||
        k === "props" ||
        k === "pageProps" ||
        k === "__nextPageProps"
      ) {
        walk(v, depth + 1);
      }
    }
  }

  walk(structuredData);

  if (prices.length === 0) return null;
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);

  return {
    minPrice,
    maxPrice,
    currency: state.currency,
    formatted: formatRange(minPrice, maxPrice, state.currency),
    source: state.sourceKind,
    confidence: "verified",
    notes:
      state.sourceKind === "direct-api"
        ? "Found directly in structured API priceRanges payload."
        : "Found directly in page Schema.org JSON-LD (AggregateOffer / Offer) or embedded hydration data.",
    parametersUsed: { dataPoints: prices.length },
  };
}

/**
 * Stage 2: Check if extracted records from page DOM / AI already contain explicit numeric prices
 */
function extractFromRecords(
  records: ExtractedRecord[]
): PriceRangeResolution | null {
  const prices: number[] = [];
  let currency = "USD";

  for (const r of records) {
    if (typeof r.currency === "string" && r.currency.trim()) {
      currency = r.currency.trim().toUpperCase().slice(0, 3);
    }
    const candidates = [
      toNum(r.minPrice),
      toNum(r.maxPrice),
      toNum(r.lowPrice),
      toNum(r.highPrice),
      toNum(r.price),
    ];
    for (const c of candidates) {
      if (c !== null) prices.push(c);
    }
    if (typeof r.priceRange === "string") {
      const matches = r.priceRange.match(/\d[\d,]*(?:\.\d{1,2})?/g);
      if (matches) {
        for (const m of matches) {
          const n = toNum(m);
          if (n !== null) prices.push(n);
        }
      }
    }
  }

  if (prices.length === 0) return null;
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);

  return {
    minPrice,
    maxPrice,
    currency,
    formatted: formatRange(minPrice, maxPrice, currency),
    source: "direct-page",
    confidence: "verified",
    notes: "Extracted directly from visible page content / DOM.",
    parametersUsed: { matchedPrices: prices.length },
  };
}

/**
 * Extract real event/item signals from URL slug, Ticketmaster API JSON, or fetched page (never from error/block titles).
 */
function parseSignals(
  url: string,
  page: FetchedPage | null,
  records: ExtractedRecord[]
): EventSignals {
  const signals: EventSignals = {
    name: null,
    venue: null,
    city: null,
    country: null,
    category: null,
    genre: null,
    date: null,
    currency: "USD",
    tmEventId: null,
    sourceDomain: "",
    hasEventContext: false,
  };

  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    signals.sourceDomain = host;

    if (host.endsWith(".co.uk")) signals.currency = "GBP";
    else if (
      host.endsWith(".eu") ||
      host.endsWith(".de") ||
      host.endsWith(".fr") ||
      host.endsWith(".ie") ||
      host.endsWith(".nl") ||
      host.endsWith(".es")
    ) {
      signals.currency = "EUR";
    } else if (host.endsWith(".ca")) signals.currency = "CAD";
    else if (host.endsWith(".com.au")) signals.currency = "AUD";

    const isTicketingDomain =
      /(ticketmaster|livenation|stubhub|seatgeek|vividseats|axs|eventbrite|dice\.fm|ticketweb)/i.test(
        host
      );

    const pathParts = parsed.pathname.split("/").filter(Boolean);
    const eventIdx = pathParts.findIndex((p) => p.toLowerCase() === "event");
    const artistIdx = pathParts.findIndex((p) => p.toLowerCase() === "artist");

    if (eventIdx >= 0 && pathParts[eventIdx + 1]) {
      signals.tmEventId = pathParts[eventIdx + 1];
      signals.hasEventContext = true;
    }

    if (eventIdx > 0) {
      const slug = decodeURIComponent(pathParts[eventIdx - 1]);
      const dateMatch = slug.match(/(\d{2}-\d{2}-\d{4}|\d{4}-\d{2}-\d{2})/);
      if (dateMatch) signals.date = dateMatch[1];
      const cleanSlug = slug
        .replace(/(\d{2}-\d{2}-\d{4}|\d{4}-\d{2}-\d{2})/, "")
        .replace(/-/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (isValidEntityName(cleanSlug)) {
        signals.name = cleanSlug;
        signals.hasEventContext = true;
      }
    } else if (artistIdx > 0 && isTicketingDomain) {
      const slug = decodeURIComponent(pathParts[artistIdx - 1])
        .replace(/-tickets$/i, "")
        .replace(/-/g, " ")
        .trim();
      if (isValidEntityName(slug)) {
        signals.name = slug;
        signals.hasEventContext = true;
      }
    }

    // Detect city from slug if present
    if (signals.name) {
      const lower = signals.name.toLowerCase();
      for (const city of KNOWN_CITIES) {
        if (lower.includes(city)) {
          signals.city = city
            .split(" ")
            .map((w) => w[0].toUpperCase() + w.slice(1))
            .join(" ");
          break;
        }
      }
      if (isTicketingDomain && !signals.category) {
        if (
          /\b(nfl|nba|mlb|nhl|mls|ufc|wwe|fc|united|lakers|yankees|celtics|cowboys|vs\.?|game|match|cup|bowl)\b/i.test(
            lower
          )
        ) {
          signals.category = "Sports";
        } else if (
          /\b(broadway|musical|theatre|theater|ballet|opera|symphony|comedy|stand up|cirque)\b/i.test(
            lower
          )
        ) {
          signals.category = "Arts & Theatre";
        } else if (/\b(festival|coachella|lollapalooza|pass)\b/i.test(lower)) {
          signals.category = "Festival";
        } else {
          signals.category = "Music / Live Event";
        }
      }
    }
  } catch {
    // ignore invalid URL parse
  }

  // Pull from Ticketmaster Discovery API JSON if rawJson is present
  if (page?.rawJson && typeof page.rawJson === "object") {
    const firstArrayItem = Array.isArray(page.rawJson)
      ? (page.rawJson[0] as Record<string, unknown> | undefined)
      : undefined;
    if (firstArrayItem && typeof firstArrayItem === "object") {
      if (typeof firstArrayItem.name === "string" && isValidEntityName(firstArrayItem.name)) {
        signals.name = firstArrayItem.name;
        signals.hasEventContext = true;
      }
      if (typeof firstArrayItem.venue === "string") signals.venue = firstArrayItem.venue;
      if (typeof firstArrayItem.city === "string") signals.city = firstArrayItem.city;
      if (typeof firstArrayItem.country === "string") signals.country = firstArrayItem.country;
      if (typeof firstArrayItem.category === "string") signals.category = firstArrayItem.category;
      if (typeof firstArrayItem.genre === "string") signals.genre = firstArrayItem.genre;
      if (typeof firstArrayItem.date === "string") signals.date = firstArrayItem.date;
    }

    const root = page.rawJson as Record<string, unknown>;
    const embedded = root._embedded as Record<string, unknown> | undefined;
    const ev = (
      Array.isArray(embedded?.events) ? embedded.events[0] : root
    ) as Record<string, unknown> | undefined;

    if (ev && typeof ev === "object") {
      if (typeof ev.name === "string" && isValidEntityName(ev.name)) {
        signals.name = ev.name;
        signals.hasEventContext = true;
      }
      const dates = ev.dates as { start?: { localDate?: string } } | undefined;
      if (dates?.start?.localDate) signals.date = dates.start.localDate;
      const cls = Array.isArray(ev.classifications)
        ? (ev.classifications[0] as {
            segment?: { name?: string };
            genre?: { name?: string };
          })
        : undefined;
      if (cls?.segment?.name) signals.category = cls.segment.name;
      if (cls?.genre?.name) signals.genre = cls.genre.name;
      const venues = (
        ev._embedded as { venues?: Array<Record<string, unknown>> } | undefined
      )?.venues;
      const v0 = venues?.[0];
      if (v0) {
        if (typeof v0.name === "string") signals.venue = v0.name;
        const cityObj = v0.city as { name?: string } | undefined;
        if (cityObj?.name) signals.city = cityObj.name;
        const countryObj = v0.country as { countryCode?: string } | undefined;
        if (countryObj?.countryCode) signals.country = countryObj.countryCode;
      }
    }
  }

  // Only inspect page title & records if the page was NOT blocked
  if (page && !page.blocked) {
    const cleanedTitle = page.title
      .replace(/\s*\|\s*Ticketmaster.*$/i, "")
      .replace(/\s*-\s*Tickets.*$/i, "")
      .trim();
    if (!signals.name && isValidEntityName(cleanedTitle)) {
      signals.name = cleanedTitle;
    }

    const first = records[0];
    if (first) {
      if (
        !signals.name &&
        typeof first.name === "string" &&
        isValidEntityName(first.name)
      ) {
        signals.name = first.name;
      }
      if (!signals.venue && typeof first.venue === "string") {
        signals.venue = first.venue;
        signals.hasEventContext = true;
      }
      if (!signals.venue && typeof first.location === "string") {
        signals.venue = first.location;
        signals.hasEventContext = true;
      }
      if (!signals.city && typeof first.city === "string") signals.city = first.city;
      if (!signals.category && typeof first.category === "string")
        signals.category = first.category;
      if (!signals.genre && typeof first.genre === "string") signals.genre = first.genre;
      if (!signals.date && typeof first.date === "string") {
        signals.date = first.date;
        signals.hasEventContext = true;
      }
    }
  }

  return signals;
}

/**
 * Optional official enrichment: Ticketmaster Discovery API v2
 */
async function enrichFromTicketmasterDiscovery(
  signals: EventSignals,
  tmApiKey?: string
): Promise<EventSignals> {
  const key = tmApiKey || process.env.TICKETMASTER_API_KEY;
  if (!key || !signals.tmEventId) return signals;

  try {
    const res = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events/${encodeURIComponent(
        signals.tmEventId
      )}.json?apikey=${encodeURIComponent(key)}`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return signals;
    const ev = (await res.json()) as Record<string, unknown>;
    const updated = { ...signals };
    if (typeof ev.name === "string" && isValidEntityName(ev.name)) {
      updated.name = ev.name;
      updated.hasEventContext = true;
    }
    const dates = ev.dates as { start?: { localDate?: string } } | undefined;
    if (dates?.start?.localDate) updated.date = dates.start.localDate;
    const cls = Array.isArray(ev.classifications)
      ? (ev.classifications[0] as {
          segment?: { name?: string };
          genre?: { name?: string };
        })
      : undefined;
    if (cls?.segment?.name) updated.category = cls.segment.name;
    if (cls?.genre?.name) updated.genre = cls.genre.name;
    const venues = (
      ev._embedded as { venues?: Array<Record<string, unknown>> } | undefined
    )?.venues;
    const v0 = venues?.[0];
    if (v0) {
      if (typeof v0.name === "string") updated.venue = v0.name;
      const cityObj = v0.city as { name?: string } | undefined;
      if (cityObj?.name) updated.city = cityObj.name;
      const countryObj = v0.country as { countryCode?: string } | undefined;
      if (countryObj?.countryCode) updated.country = countryObj.countryCode;
    }
    return updated;
  } catch {
    return signals;
  }
}

/**
 * Stage 3: Cross-Market Public Price Lookup via official SeatGeek Events API v2
 */
async function lookupCrossMarketSeatGeek(
  signals: EventSignals,
  clientId?: string
): Promise<PriceRangeResolution | null> {
  const key = clientId || process.env.SEATGEEK_CLIENT_ID;
  if (!key || !isValidEntityName(signals.name)) return null;

  try {
    const params = new URLSearchParams({
      client_id: key,
      q: (signals.name || "").slice(0, 80),
      per_page: "5",
    });
    if (signals.city) params.set("venue.city", signals.city);

    const res = await fetch(
      `https://api.seatgeek.com/2/events?${params.toString()}`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      events?: Array<{
        title?: string;
        stats?: {
          lowest_price?: number | null;
          highest_price?: number | null;
          average_price?: number | null;
          median_price?: number | null;
          listing_count?: number | null;
        };
      }>;
    };

    const matched = data.events?.find(
      (e) =>
        e.stats &&
        typeof e.stats.lowest_price === "number" &&
        typeof e.stats.highest_price === "number"
    );
    if (!matched?.stats?.lowest_price || !matched.stats.highest_price) {
      return null;
    }

    const minPrice = matched.stats.lowest_price;
    const maxPrice = matched.stats.highest_price;

    return {
      minPrice,
      maxPrice,
      currency: "USD",
      formatted: formatRange(minPrice, maxPrice, "USD"),
      source: "cross-market:seatgeek",
      confidence: "high",
      notes: `Live secondary-market price range from SeatGeek for "${matched.title}" (${matched.stats.listing_count ?? "multiple"} active listings).`,
      parametersUsed: {
        matchedEvent: matched.title || signals.name,
        averagePrice: matched.stats.average_price ?? null,
        medianPrice: matched.stats.median_price ?? null,
        listingCount: matched.stats.listing_count ?? null,
      },
    };
  } catch {
    return null;
  }
}

/**
 * Stage 4A: AI-Powered Parameter PriceRange Predictor (requires real event context + configured AI key)
 */
async function predictWithAI(
  signals: EventSignals,
  aiConfig?: {
    provider?: AIProviderType;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  }
): Promise<{ resolution: PriceRangeResolution | null; aiError?: string }> {
  const active = resolveActiveAIProvider(aiConfig);
  if (active.provider === "heuristic" || !active.apiKey) {
    return { resolution: null };
  }

  if (!signals.hasEventContext || !isValidEntityName(signals.name)) {
    return { resolution: null };
  }

  const prompt = `You are a live-event ticket pricing analyst. Estimate a realistic primary/resale ticket priceRange ONLY if the event parameters below identify a real recognizable event, artist, sports team, or venue. If the parameters are too vague or not a real ticketed event, return {"minPrice":null,"maxPrice":null,"reasoning":"Insufficient event details"}.
Return ONLY valid JSON:
{"minPrice":<number|null>,"maxPrice":<number|null>,"currency":"${signals.currency}","confidence":"medium"|"low","reasoning":"1 short sentence citing artist/event tier, venue, and city."}

EVENT PARAMETERS:
${JSON.stringify({
  name: signals.name,
  venue: signals.venue,
  city: signals.city,
  category: signals.category,
  genre: signals.genre,
  date: signals.date,
  domain: signals.sourceDomain,
})}`;

  try {
    let raw = "";
    if (active.provider === "groq" || active.provider === "openai") {
      const endpoint = `${(active.baseUrl || "https://api.openai.com/v1").replace(
        /\/$/,
        ""
      )}/chat/completions`;
      const modelName =
        active.model ||
        (active.provider === "groq" ? "openai/gpt-oss-20b" : "gpt-4o-mini");
      const reqBody: Record<string, unknown> = {
        model: modelName,
        temperature: 0.2,
        max_tokens: 240,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
      };
      if (active.provider === "groq" && modelName.includes("gpt-oss")) {
        reqBody.reasoning_effort = "low";
      }
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${active.apiKey}`,
        },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        return {
          resolution: null,
          aiError: `${active.provider} HTTP ${res.status}`,
        };
      }
      const d = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      raw = d.choices?.[0]?.message?.content || "";
    } else if (active.provider === "gemini") {
      const model = active.model || "gemini-2.5-flash";
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          model
        )}:generateContent?key=${encodeURIComponent(active.apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 220,
              responseMimeType: "application/json",
            },
          }),
          signal: AbortSignal.timeout(10000),
        }
      );
      if (!res.ok) {
        return { resolution: null, aiError: `gemini HTTP ${res.status}` };
      }
      const d = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      raw = d.candidates?.[0]?.content?.parts?.[0]?.text || "";
    } else if (active.provider === "anthropic") {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": active.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: active.model || "claude-3-5-haiku-latest",
          max_tokens: 220,
          temperature: 0.2,
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        return { resolution: null, aiError: `anthropic HTTP ${res.status}` };
      }
      const d = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      raw = d.content?.find((c) => c.type === "text")?.text || "";
    }

    const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/g, "").trim();
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    const parsed = JSON.parse(
      first !== -1 && last > first ? cleaned.slice(first, last + 1) : cleaned
    ) as {
      minPrice?: number | null;
      maxPrice?: number | null;
      currency?: string;
      confidence?: "medium" | "low";
      reasoning?: string;
    };

    const minPrice = toNum(parsed.minPrice);
    const maxPrice = toNum(parsed.maxPrice);
    if (minPrice === null || maxPrice === null) {
      return { resolution: null };
    }

    const currency = parsed.currency || signals.currency;
    const lo = Math.min(minPrice, maxPrice);
    const hi = Math.max(minPrice, maxPrice);

    return {
      resolution: {
        minPrice: lo,
        maxPrice: hi,
        currency,
        formatted: formatRange(lo, hi, currency),
        source: "predicted-ai",
        confidence: parsed.confidence === "medium" ? "medium" : "low",
        notes: `AI estimate (${active.provider}/${active.model}): ${
          parsed.reasoning || "Based on event, venue, and city parameters."
        }`,
        parametersUsed: {
          name: signals.name,
          category: signals.category,
          venue: signals.venue,
          city: signals.city,
          date: signals.date,
        },
      },
    };
  } catch (err) {
    return {
      resolution: null,
      aiError: err instanceof Error ? err.message : "AI prediction failed",
    };
  }
}

/**
 * Stage 4B: Parametric Predictor — ONLY runs when sufficient concrete event parameters exist
 * (never fabricates a $35 guess for bare/unknown/non-event URLs).
 */
function predictParametricallyIfSupported(
  signals: EventSignals
): PriceRangeResolution | null {
  if (!signals.hasEventContext || !isValidEntityName(signals.name)) {
    return null;
  }

  // Require concrete event signals beyond just a name (at least category + one of venue/city/date)
  const detailCount = [
    signals.category,
    signals.venue,
    signals.city,
    signals.date,
  ].filter(Boolean).length;

  if (detailCount < 2) {
    return null;
  }

  const category = (signals.category || "").toLowerCase();
  let baseMin = 45;
  let baseMax = 220;

  if (category.includes("festival")) {
    baseMin = 120;
    baseMax = 550;
  } else if (category.includes("sport")) {
    baseMin = 45;
    baseMax = 380;
  } else if (category.includes("music")) {
    baseMin = 50;
    baseMax = 320;
  } else if (category.includes("art") || category.includes("theatre")) {
    baseMin = 45;
    baseMax = 240;
  }

  const venueText = `${signals.venue || ""} ${signals.name || ""}`.toLowerCase();
  let venueTier = "Standard Venue";
  let venueMultiplier = 1.0;

  if (/\b(stadium|dome|field|park|bowl|sofi|metlife|wembley|at&t)\b/.test(venueText)) {
    venueTier = "Stadium";
    venueMultiplier = 1.45;
  } else if (
    /\b(arena|center|centre|garden|msg|o2|forum|pavilion|amphitheat)\b/.test(venueText)
  ) {
    venueTier = "Arena / Amphitheatre";
    venueMultiplier = 1.25;
  } else if (/\b(theat|hall|opera|playhouse|auditorium)\b/.test(venueText)) {
    venueTier = "Theatre / Hall";
    venueMultiplier = 1.0;
  } else if (/\b(club|bar|lounge|tavern|room|house of blues)\b/.test(venueText)) {
    venueTier = "Club / Intimate";
    venueMultiplier = 0.65;
  }

  const cityText = `${signals.city || ""} ${signals.name || ""}`.toLowerCase();
  let marketTier = "Standard Market";
  let cityMultiplier = 1.0;

  if (
    /\b(new york|manhattan|brooklyn|los angeles|inglewood|san francisco|las vegas|london|miami|chicago|boston|toronto|sydney)\b/.test(
      cityText
    )
  ) {
    marketTier = "Tier-1 Metro";
    cityMultiplier = 1.3;
  } else if (
    /\b(dallas|houston|atlanta|seattle|denver|austin|nashville|philadelphia|phoenix|manchester|dublin|paris|berlin)\b/.test(
      cityText
    )
  ) {
    marketTier = "Tier-2 Major Metro";
    cityMultiplier = 1.1;
  }

  let leadTimeLabel = "Unknown";
  let leadMultiplier = 1.0;
  if (signals.date) {
    const parsedDate = Date.parse(signals.date);
    if (!Number.isNaN(parsedDate)) {
      const daysUntil = Math.round(
        (parsedDate - Date.now()) / (1000 * 60 * 60 * 24)
      );
      if (daysUntil >= 0 && daysUntil <= 14) {
        leadTimeLabel = `${daysUntil}d (short-notice)`;
        leadMultiplier = 1.15;
      } else if (daysUntil > 14 && daysUntil <= 90) {
        leadTimeLabel = `${daysUntil}d (standard)`;
        leadMultiplier = 1.05;
      } else if (daysUntil > 90) {
        leadTimeLabel = `${daysUntil}d (advance)`;
        leadMultiplier = 0.95;
      }
    }
  }

  const totalMult = venueMultiplier * cityMultiplier * leadMultiplier;
  const minPrice = Math.max(20, Math.round((baseMin * totalMult) / 5) * 5);
  const maxPrice = Math.max(
    minPrice + 30,
    Math.round((baseMax * totalMult) / 10) * 10
  );

  return {
    minPrice,
    maxPrice,
    currency: signals.currency,
    formatted: formatRange(minPrice, maxPrice, signals.currency),
    source: "predicted-parametric",
    confidence: "low",
    notes: `Estimated via parametric model from parsed event details (${signals.category || "Event"} × ${venueTier} × ${marketTier}). Add SEATGEEK_CLIENT_ID for live market prices or GROQ_API_KEY for AI estimation.`,
    parametersUsed: {
      name: signals.name,
      category: signals.category,
      venueTier,
      marketTier,
      leadTime: leadTimeLabel,
      multiplier: Math.round(totalMult * 100) / 100,
    },
  };
}

/**
 * Full 4-Stage PriceRange Resolution & Prediction Waterfall (strict QA gating — never fabricates prices)
 */
export async function resolveOrPredictPriceRange(options: {
  url: string;
  page: FetchedPage | null;
  records: ExtractedRecord[];
  prompt: string;
  aiConfig?: {
    provider?: AIProviderType;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  };
  integrations?: {
    seatgeekClientId?: string;
    ticketmasterApiKey?: string;
  };
}): Promise<PriceRangeResolution> {
  // Stage 1: Direct Schema.org JSON-LD / Hydration / API priceRanges
  if (options.page && !options.page.blocked && options.page.structuredData.length > 0) {
    const structured = extractFromStructuredData(options.page.structuredData);
    if (structured) return structured;
  }

  // Stage 2: Direct Page DOM / AI Extracted Prices
  if (!options.page?.blocked) {
    const fromRecords = extractFromRecords(options.records);
    if (fromRecords) return fromRecords;
  }

  // Gather real signals from URL slug, API payload, or unblocked page
  let signals = parseSignals(options.url, options.page, options.records);
  signals = await enrichFromTicketmasterDiscovery(
    signals,
    options.integrations?.ticketmasterApiKey
  );

  // Stage 3: Cross-Market Live Lookup (SeatGeek API v2)
  const crossMarket = await lookupCrossMarketSeatGeek(
    signals,
    options.integrations?.seatgeekClientId
  );
  if (crossMarket) return crossMarket;

  // Stage 4A: AI-Assisted Parameter Prediction (Groq / Gemini / OpenAI / Anthropic)
  const aiAttempt = await predictWithAI(signals, options.aiConfig);
  if (aiAttempt.resolution) return aiAttempt.resolution;

  // Stage 4B: Parametric Prediction (ONLY if concrete event parameters exist)
  const parametric = predictParametricallyIfSupported(signals);
  if (parametric) return parametric;

  // Honest unavailable state — never invent fake $35 numbers
  const reasonParts: string[] = [];
  if (options.page?.blocked) {
    reasonParts.push("Target site blocked automated scraping.");
  } else {
    reasonParts.push("No priceRange found on the page or in structured JSON-LD.");
  }
  if (!signals.hasEventContext || !isValidEntityName(signals.name)) {
    reasonParts.push(
      "Not enough event metadata (name, venue, city, category) was found to reliably estimate a priceRange."
    );
  }
  if (signals.tmEventId && !process.env.TICKETMASTER_API_KEY && !options.integrations?.ticketmasterApiKey) {
    reasonParts.push(
      "Tip: Add a free TICKETMASTER_API_KEY to fetch event metadata for bare Ticketmaster IDs, and SEATGEEK_CLIENT_ID for live market prices."
    );
  }
  if (aiAttempt.aiError) {
    reasonParts.push(`AI predictor returned: ${aiAttempt.aiError}.`);
  }

  return {
    minPrice: null,
    maxPrice: null,
    currency: signals.currency,
    formatted: "Unavailable",
    source: "unavailable",
    confidence: "low",
    notes: reasonParts.join(" "),
    parametersUsed: {
      name: signals.name,
      venue: signals.venue,
      city: signals.city,
      category: signals.category,
      tmEventId: signals.tmEventId,
    },
  };
}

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
}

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

    // Schema.org AggregateOffer / Offer
    const low = toNum(obj.lowPrice) ?? toNum(obj.minPrice) ?? toNum(obj.min);
    const high = toNum(obj.highPrice) ?? toNum(obj.maxPrice) ?? toNum(obj.max);
    const single = toNum(obj.price);

    if (low !== null) prices.push(low);
    if (high !== null) prices.push(high);
    if (single !== null && low === null && high === null) prices.push(single);

    // Ticketmaster Discovery API legacy / partner priceRanges array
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
 * Extract event/item signals from URL slug (e.g. Ticketmaster URLs), page metadata, or extracted records
 */
function parseSignals(
  url: string,
  page: FetchedPage | null,
  records: ExtractedRecord[],
  prompt: string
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
  };

  // Parse Ticketmaster URL slug & event ID
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith(".co.uk")) signals.currency = "GBP";
    else if (host.endsWith(".eu") || host.endsWith(".de") || host.endsWith(".fr") || host.endsWith(".ie")) {
      signals.currency = "EUR";
    } else if (host.endsWith(".ca")) signals.currency = "CAD";
    else if (host.endsWith(".com.au")) signals.currency = "AUD";

    const pathParts = parsed.pathname.split("/").filter(Boolean);
    const eventIdx = pathParts.findIndex((p) => p.toLowerCase() === "event");
    if (eventIdx >= 0 && pathParts[eventIdx + 1]) {
      signals.tmEventId = pathParts[eventIdx + 1];
    }
    if (eventIdx > 0) {
      const slug = pathParts[eventIdx - 1];
      const dateMatch = slug.match(/(\d{2}-\d{2}-\d{4}|\d{4}-\d{2}-\d{2})/);
      if (dateMatch) signals.date = dateMatch[1];
      const cleanSlug = slug
        .replace(/(\d{2}-\d{2}-\d{4}|\d{4}-\d{2}-\d{2})/, "")
        .replace(/-/g, " ")
        .trim();
      if (cleanSlug) signals.name = cleanSlug;
    }
  } catch {
    // ignore URL parse error
  }

  // Pull from Ticketmaster Discovery API JSON if rawJson is present
  if (page?.rawJson && typeof page.rawJson === "object") {
    const root = page.rawJson as Record<string, unknown>;
    const embedded = root._embedded as Record<string, unknown> | undefined;
    const ev = (
      Array.isArray(embedded?.events) ? embedded.events[0] : root
    ) as Record<string, unknown> | undefined;

    if (ev && typeof ev === "object") {
      if (typeof ev.name === "string") signals.name = ev.name;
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
      const venues = (ev._embedded as { venues?: Array<Record<string, unknown>> } | undefined)
        ?.venues;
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

  // Pull from page title or extracted records
  if (!signals.name && page?.title) {
    signals.name = page.title.replace(/\s*\|\s*Ticketmaster.*$/i, "").trim();
  }
  const first = records[0];
  if (first) {
    if (!signals.name && typeof first.name === "string") signals.name = first.name;
    if (!signals.venue && typeof first.venue === "string") signals.venue = first.venue;
    if (!signals.venue && typeof first.location === "string") signals.venue = first.location;
    if (!signals.city && typeof first.city === "string") signals.city = first.city;
    if (!signals.category && typeof first.category === "string") signals.category = first.category;
    if (!signals.genre && typeof first.genre === "string") signals.genre = first.genre;
    if (!signals.date && typeof first.date === "string") signals.date = first.date;
  }

  // Detect category/city hints from combined context text
  const combined = `${signals.name || ""} ${signals.venue || ""} ${page?.title || ""} ${prompt}`.toLowerCase();
  if (!signals.category) {
    if (/\b(nfl|nba|mlb|nhl|mls|ufc|fc|united|lakers|yankees|stadium|vs\.?|game|match|cup)\b/.test(combined)) {
      signals.category = "Sports";
    } else if (/\b(broadway|musical|theatre|theater|ballet|opera|symphony|comedy|stand-up)\b/.test(combined)) {
      signals.category = "Arts & Theatre";
    } else if (/\b(festival|coachella|lollapalooza|pass|3-day)\b/.test(combined)) {
      signals.category = "Festival";
    } else if (/\b(tour|concert|live|arena|tickets|ticketmaster|music)\b/.test(combined)) {
      signals.category = "Music";
    }
  }

  return signals;
}

/**
 * Optional official enrichment: Ticketmaster Discovery API v2 (free tier still gives venue, city, segment, genre, date)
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
    if (typeof ev.name === "string") updated.name = ev.name;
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
    const venues = (ev._embedded as { venues?: Array<Record<string, unknown>> } | undefined)
      ?.venues;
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
  if (!key || !signals.name) return null;

  try {
    const params = new URLSearchParams({
      client_id: key,
      q: signals.name.slice(0, 80),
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
      notes: `Resolved via live SeatGeek secondary-market listing stats for "${matched.title}" (${matched.stats.listing_count ?? "multiple"} active listings).`,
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
 * Stage 4A: AI-Powered Parameter PriceRange Predictor (when an LLM API key is configured)
 */
async function predictWithAI(
  signals: EventSignals,
  aiConfig?: {
    provider?: AIProviderType;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  }
): Promise<PriceRangeResolution | null> {
  const active = resolveActiveAIProvider(aiConfig);
  if (active.provider === "heuristic" || !active.apiKey) return null;

  const prompt = `Estimate the realistic primary + market ticket priceRange for this event using its venue tier, market/city cost, category/genre, and event timing.
Return ONLY valid JSON:
{
  "minPrice": <number>,
  "maxPrice": <number>,
  "currency": "${signals.currency}",
  "confidence": "medium" | "low",
  "reasoning": "1 concise sentence citing venue tier, city market, and category factors."
}

EVENT PARAMETERS:
${JSON.stringify(signals, null, 2)}`;

  try {
    let raw = "";
    if (active.provider === "gemini") {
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
            generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
          }),
          signal: AbortSignal.timeout(10000),
        }
      );
      if (!res.ok) return null;
      const d = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      raw = d.candidates?.[0]?.content?.parts?.[0]?.text || "";
    } else if (active.provider === "groq" || active.provider === "openai") {
      const endpoint = `${(active.baseUrl || "https://api.openai.com/v1").replace(
        /\/$/,
        ""
      )}/chat/completions`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${active.apiKey}`,
        },
        body: JSON.stringify({
          model: active.model || (active.provider === "groq" ? "llama-3.1-8b-instant" : "gpt-4o-mini"),
          temperature: 0.2,
          max_tokens: 220,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return null;
      const d = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      raw = d.choices?.[0]?.message?.content || "";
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
          max_tokens: 400,
          temperature: 0.2,
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return null;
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
      minPrice?: number;
      maxPrice?: number;
      currency?: string;
      confidence?: "medium" | "low";
      reasoning?: string;
    };

    const minPrice = toNum(parsed.minPrice);
    const maxPrice = toNum(parsed.maxPrice);
    if (minPrice === null || maxPrice === null) return null;
    const currency = parsed.currency || signals.currency;

    return {
      minPrice: Math.min(minPrice, maxPrice),
      maxPrice: Math.max(minPrice, maxPrice),
      currency,
      formatted: formatRange(
        Math.min(minPrice, maxPrice),
        Math.max(minPrice, maxPrice),
        currency
      ),
      source: "predicted-ai",
      confidence: parsed.confidence === "medium" ? "medium" : "low",
      notes: `Estimated via ${active.provider} using event parameters: ${
        parsed.reasoning || "venue tier, market, and category benchmarks."
      }`,
      parametersUsed: {
        name: signals.name,
        category: signals.category,
        genre: signals.genre,
        venue: signals.venue,
        city: signals.city,
        date: signals.date,
      },
    };
  } catch {
    return null;
  }
}

/**
 * Stage 4B: Deterministic Parametric PriceRange Predictor (zero API keys required)
 */
function predictParametrically(signals: EventSignals): PriceRangeResolution {
  // Base ranges by category (USD equivalent)
  const category = (signals.category || "General").toLowerCase();
  let baseMin = 35;
  let baseMax = 160;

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

  // Venue capacity tier multiplier
  const venueText = `${signals.venue || ""} ${signals.name || ""}`.toLowerCase();
  let venueTier = "Standard Venue";
  let venueMultiplier = 1.0;

  if (/\b(stadium|dome|field|park|bowl|sofi|metlife|wembley|at&t)\b/.test(venueText)) {
    venueTier = "Stadium";
    venueMultiplier = 1.45;
  } else if (/\b(arena|center|centre|garden|msg|o2|forum|pavilion|amphitheat)\b/.test(venueText)) {
    venueTier = "Arena / Amphitheatre";
    venueMultiplier = 1.25;
  } else if (/\b(theat|hall|opera|playhouse|auditorium)\b/.test(venueText)) {
    venueTier = "Theatre / Hall";
    venueMultiplier = 1.0;
  } else if (/\b(club|bar|lounge|tavern|room|house of blues)\b/.test(venueText)) {
    venueTier = "Club / Intimate";
    venueMultiplier = 0.65;
  }

  // Market / City cost-of-living tier multiplier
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

  // Lead-time scarcity adjustment (events < 14 days away often have higher floor / spread)
  let leadTimeLabel = "Unknown";
  let leadMultiplier = 1.0;
  if (signals.date) {
    const parsedDate = Date.parse(signals.date);
    if (!Number.isNaN(parsedDate)) {
      const daysUntil = Math.round((parsedDate - Date.now()) / (1000 * 60 * 60 * 24));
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
  const minPrice = Math.max(15, Math.round((baseMin * totalMult) / 5) * 5);
  const maxPrice = Math.max(minPrice + 25, Math.round((baseMax * totalMult) / 10) * 10);

  return {
    minPrice,
    maxPrice,
    currency: signals.currency,
    formatted: formatRange(minPrice, maxPrice, signals.currency),
    source: "predicted-parametric",
    confidence: signals.venue || signals.city || signals.category ? "medium" : "low",
    notes: `Predicted via parametric model because live priceRange was unavailable/removed (${signals.category || "General"} × ${venueTier} × ${marketTier}). Add SEATGEEK_CLIENT_ID for live market cross-lookup or an AI key for deeper estimation.`,
    parametersUsed: {
      name: signals.name,
      category: signals.category || "General",
      venueTier,
      marketTier,
      leadTime: leadTimeLabel,
      multiplier: Math.round(totalMult * 100) / 100,
    },
  };
}

/**
 * Full 4-Stage PriceRange Resolution & Prediction Waterfall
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
  if (options.page && options.page.structuredData.length > 0) {
    const structured = extractFromStructuredData(options.page.structuredData);
    if (structured) return structured;
  }

  // Stage 2: Direct Page DOM / AI Extracted Prices
  const fromRecords = extractFromRecords(options.records);
  if (fromRecords) return fromRecords;

  // Gather signals from URL, page, records + optional Ticketmaster Discovery API v2 enrichment
  let signals = parseSignals(
    options.url,
    options.page,
    options.records,
    options.prompt
  );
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

  // Stage 4A: AI-Assisted Parameter Prediction
  const aiPredicted = await predictWithAI(signals, options.aiConfig);
  if (aiPredicted) return aiPredicted;

  // Stage 4B: Deterministic Parametric Prediction (always returns a transparent estimate)
  return predictParametrically(signals);
}

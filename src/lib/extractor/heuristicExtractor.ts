import { ExtractedRecord, FetchedPage } from "../types";

const CURRENCY_MAP: Record<string, string> = {
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  USD: "USD",
  EUR: "EUR",
  GBP: "GBP",
  CAD: "CAD",
  AUD: "AUD",
};

const PRICE_RANGE_REGEX =
  /(USD|EUR|GBP|CAD|AUD|\$|€|£)\s?(\d{1,3}(?:,\d{3})+|\d{1,6})(?:\.\d{1,2})?\s*(?:-|–|—|to)\s*(?:USD|EUR|GBP|CAD|AUD|\$|€|£)?\s?(\d{1,3}(?:,\d{3})+|\d{1,6})(?:\.\d{1,2})?/gi;

const SINGLE_PRICE_REGEX =
  /(USD|EUR|GBP|CAD|AUD|\$|€|£)\s?(\d{1,3}(?:,\d{3})+|\d{1,6})(?:\.\d{1,2})?/gi;

function parseNumber(str: string): number {
  return Number.parseFloat(str.replace(/,/g, ""));
}

function normalizeCurrency(token: string): string {
  return CURRENCY_MAP[token.toUpperCase()] || CURRENCY_MAP[token] || "USD";
}

function flattenJsonRecords(rawJson: unknown): ExtractedRecord[] {
  const candidates: unknown[] = [];
  if (Array.isArray(rawJson)) {
    candidates.push(...rawJson);
  } else if (rawJson && typeof rawJson === "object") {
    const obj = rawJson as Record<string, unknown>;
    const embedded = obj._embedded as Record<string, unknown> | undefined;
    if (embedded && Array.isArray(embedded.events)) {
      candidates.push(...embedded.events);
    } else {
      const arrayKey = Object.keys(obj).find((k) => Array.isArray(obj[k]));
      if (arrayKey && Array.isArray(obj[arrayKey])) {
        candidates.push(...(obj[arrayKey] as unknown[]));
      } else {
        candidates.push(obj);
      }
    }
  }

  return candidates
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object")
    )
    .slice(0, 60)
    .map((item) => {
      const clean: ExtractedRecord = {};
      for (const [k, v] of Object.entries(item)) {
        if (
          typeof v === "string" ||
          typeof v === "number" ||
          typeof v === "boolean" ||
          v === null
        ) {
          clean[k] = v;
        } else if (typeof v === "object") {
          clean[k] = JSON.stringify(v).slice(0, 200);
        }
      }
      return clean;
    });
}

function extractPricesFromText(line: string): {
  minPrice: number | null;
  maxPrice: number | null;
  currency: string;
} | null {
  PRICE_RANGE_REGEX.lastIndex = 0;
  const rangeMatch = PRICE_RANGE_REGEX.exec(line);
  if (rangeMatch) {
    const a = parseNumber(rangeMatch[2]);
    const b = parseNumber(rangeMatch[3]);
    return {
      minPrice: Math.min(a, b),
      maxPrice: Math.max(a, b),
      currency: normalizeCurrency(rangeMatch[1]),
    };
  }

  SINGLE_PRICE_REGEX.lastIndex = 0;
  const singleMatch = SINGLE_PRICE_REGEX.exec(line);
  if (singleMatch) {
    const val = parseNumber(singleMatch[2]);
    return {
      minPrice: val,
      maxPrice: val,
      currency: normalizeCurrency(singleMatch[1]),
    };
  }
  return null;
}

export function extractHeuristically(
  page: FetchedPage
): { records: ExtractedRecord[]; summary: string } {
  // 1. Direct JSON API payload (including Ticketmaster Discovery API _embedded.events)
  if (page.rawJson) {
    const records = flattenJsonRecords(page.rawJson);
    return {
      records,
      summary: `Extracted ${records.length} record(s) from JSON API response.`,
    };
  }

  // 2. Schema.org JSON-LD Event / Product structured records
  const jsonLdRecords: ExtractedRecord[] = [];
  for (const item of page.structuredData) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const type = String(obj["@type"] || "");
    if (/event|product|offer/i.test(type)) {
      const offers = (obj.offers && typeof obj.offers === "object"
        ? Array.isArray(obj.offers)
          ? obj.offers[0]
          : obj.offers
        : undefined) as Record<string, unknown> | undefined;
      const loc = obj.location as Record<string, unknown> | undefined;
      const addr = loc?.address as Record<string, unknown> | undefined;

      jsonLdRecords.push({
        name: typeof obj.name === "string" ? obj.name : page.title,
        type,
        date: typeof obj.startDate === "string" ? obj.startDate : null,
        venue: typeof loc?.name === "string" ? loc.name : null,
        city: typeof addr?.addressLocality === "string" ? addr.addressLocality : null,
        minPrice:
          typeof offers?.lowPrice === "number" || typeof offers?.lowPrice === "string"
            ? Number(offers.lowPrice) || null
            : typeof offers?.price === "number" || typeof offers?.price === "string"
              ? Number(offers.price) || null
              : null,
        maxPrice:
          typeof offers?.highPrice === "number" || typeof offers?.highPrice === "string"
            ? Number(offers.highPrice) || null
            : typeof offers?.price === "number" || typeof offers?.price === "string"
              ? Number(offers.price) || null
              : null,
        currency:
          typeof offers?.priceCurrency === "string" ? offers.priceCurrency : null,
      });
    }
  }

  if (jsonLdRecords.length > 0) {
    return {
      records: jsonLdRecords,
      summary: `Extracted ${jsonLdRecords.length} structured Schema.org JSON-LD record(s).`,
    };
  }

  // 3. HTML Tables
  const records: ExtractedRecord[] = [];
  for (const table of page.tables) {
    const headers = table.headers.map((h, idx) => h || `col_${idx + 1}`);
    for (const row of table.rows) {
      const joined = row.join(" | ");
      const record: ExtractedRecord = {};
      headers.forEach((header, idx) => {
        const key = header
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_|_$/g, "");
        if (key && row[idx] !== undefined) record[key] = row[idx];
      });

      const priceInfo = extractPricesFromText(joined);
      if (priceInfo) {
        record.minPrice = priceInfo.minPrice;
        record.maxPrice = priceInfo.maxPrice;
        record.currency = priceInfo.currency;
      }

      if (Object.keys(record).length > 0) records.push(record);
      if (records.length >= 60) break;
    }
    if (records.length >= 60) break;
  }

  if (records.length > 0) {
    return {
      records,
      summary: `Extracted ${records.length} rows from ${page.tables.length} HTML table(s) (heuristic mode — add an AI API key for custom tag/prompt extraction).`,
    };
  }

  // 4. Price mentions in visible page text
  const lines = page.textContent
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 8 && l.length < 400);

  for (const line of lines) {
    const priceInfo = extractPricesFromText(line);
    if (priceInfo) {
      records.push({
        snippet: line.slice(0, 180),
        minPrice: priceInfo.minPrice,
        maxPrice: priceInfo.maxPrice,
        currency: priceInfo.currency,
      });
      if (records.length >= 40) break;
    }
  }

  if (records.length > 0) {
    return {
      records,
      summary: `Detected ${records.length} price mentions via heuristic parser. Add an AI API key for custom tag extraction.`,
    };
  }

  // 5. Fallback page snapshot
  return {
    records: [
      {
        title: page.title || "Untitled Page",
        description: page.description || page.textContent.slice(0, 260),
        url: page.finalUrl,
      },
    ],
    summary:
      "Page fetched. No explicit structured tables or prices matched heuristic rules — add an AI API key to extract custom tags from prose.",
  };
}

import { ExtractedRecord, FetchedPage, ScrapeInput, ScrapeResult } from "./types";
import { fetchTargetPage } from "./scraper";
import {
  fetchViaTicketmasterDiscoveryApi,
  isTicketmasterWebUrl,
} from "./scraper/ticketmasterApiAdapter";
import { extractStructuredData } from "./extractor/aiExtractor";
import { resolveOrPredictPriceRange } from "./extractor/priceRangeResolver";

function wantsPriceRange(input: ScrapeInput): boolean {
  if (input.enablePriceRangeWorkflow === false) return false;
  if (input.enablePriceRangeWorkflow === true) return true;
  const tagText = input.tags.join(" ").toLowerCase();
  const promptText = input.prompt.toLowerCase();
  return /price|pricerange|cost|ticket|rate/.test(`${tagText} ${promptText}`);
}

function attachPriceRangeToRecords(
  records: ExtractedRecord[],
  priceRange: NonNullable<ScrapeResult["priceRange"]>,
  url: string
): ExtractedRecord[] {
  // Never fabricate a synthetic row if priceRange is unavailable
  if (priceRange.source === "unavailable") {
    return records;
  }

  if (records.length === 0) {
    return [
      {
        name:
          typeof priceRange.parametersUsed.name === "string"
            ? priceRange.parametersUsed.name
            : url,
        priceRange: priceRange.formatted,
        minPrice: priceRange.minPrice,
        maxPrice: priceRange.maxPrice,
        currency: priceRange.currency,
        priceRangeSource: priceRange.source,
        confidence: priceRange.confidence,
      },
    ];
  }

  return records.map((rec) => {
    const hasPrice =
      rec.priceRange !== undefined &&
      rec.priceRange !== null &&
      rec.priceRange !== "";
    const hasMinMax = rec.minPrice !== undefined && rec.minPrice !== null;

    if (hasPrice && hasMinMax) {
      return {
        ...rec,
        priceRangeSource: rec.priceRangeSource || priceRange.source,
      };
    }

    return {
      ...rec,
      priceRange: hasPrice ? rec.priceRange : priceRange.formatted,
      minPrice: hasMinMax ? rec.minPrice : priceRange.minPrice,
      maxPrice:
        rec.maxPrice !== undefined && rec.maxPrice !== null
          ? rec.maxPrice
          : priceRange.maxPrice,
      currency: rec.currency || priceRange.currency,
      priceRangeSource: priceRange.source,
    };
  });
}

export async function runScrape(input: ScrapeInput): Promise<ScrapeResult> {
  const start = Date.now();
  const scrapedAt = new Date().toISOString();
  const shouldResolvePriceRange = wantsPriceRange(input);

  const tmKey =
    input.integrations?.ticketmasterApiKey || process.env.TICKETMASTER_API_KEY;
  const isTmUrl = isTicketmasterWebUrl(input.url);

  try {
    let page: FetchedPage | null = null;

    // Sanctioned fast-path: route Ticketmaster web URLs through official Discovery API v2 when key is available
    if (isTmUrl && tmKey) {
      page = await fetchViaTicketmasterDiscoveryApi(input.url, tmKey);
    }

    if (!page) {
      page = await fetchTargetPage({
        url: input.url,
        strategy: input.technique,
        cssSelector: input.htmlTagSelector,
      });
    }

    if (page.blocked) {
      const tmHint =
        isTmUrl && !tmKey
          ? " Add a free TICKETMASTER_API_KEY (instant at developer.ticketmaster.com) to route Ticketmaster URLs through the official Discovery API v2 instead of HTML scraping."
          : "";
      const fallbackPriceRange = shouldResolvePriceRange
        ? await resolveOrPredictPriceRange({
            url: input.url,
            page,
            records: [],
            prompt: input.prompt,
            aiConfig: input.aiConfig,
            integrations: input.integrations,
          })
        : null;

      const records = fallbackPriceRange
        ? attachPriceRangeToRecords([], fallbackPriceRange, input.url)
        : [];

      const hasEstimatedPrice =
        fallbackPriceRange && fallbackPriceRange.source !== "unavailable";

      return {
        url: input.url,
        finalUrl: page.finalUrl,
        status: "blocked",
        error: `${page.blockReason || "Target page blocked automated access."}${tmHint}`,
        techniqueUsed: page.engineUsed,
        escalatedToBrowser: page.escalatedToBrowser,
        detectedStack: page.detectedStack,
        extractionEngine: hasEstimatedPrice
          ? `price-workflow:${fallbackPriceRange.source}`
          : "none",
        title: page.title,
        summary: hasEstimatedPrice
          ? `${page.blockReason || "Direct page access was gated."} Fallback priceRange (${fallbackPriceRange.formatted}) resolved via ${fallbackPriceRange.source}.`
          : page.blockReason || "Blocked by target site.",
        records,
        priceRange: fallbackPriceRange,
        durationMs: Date.now() - start,
        scrapedAt,
      };
    }

    const extracted = await extractStructuredData({
      page,
      prompt: input.prompt,
      tags: input.tags,
      aiConfig: input.aiConfig,
    });

    let priceRange = null;
    let finalRecords = extracted.records;

    if (shouldResolvePriceRange) {
      priceRange = await resolveOrPredictPriceRange({
        url: input.url,
        page,
        records: extracted.records,
        prompt: input.prompt,
        aiConfig: input.aiConfig,
        integrations: input.integrations,
      });

      finalRecords = attachPriceRangeToRecords(
        extracted.records,
        priceRange,
        page.finalUrl
      );
    }

    return {
      url: input.url,
      finalUrl: page.finalUrl,
      status: "success",
      techniqueUsed: page.engineUsed,
      escalatedToBrowser: page.escalatedToBrowser,
      detectedStack: page.detectedStack,
      extractionEngine: extracted.engineLabel,
      tokenUsage: extracted.tokenUsage ?? null,
      title: page.title,
      summary: extracted.summary,
      records: finalRecords,
      priceRange,
      durationMs: Date.now() - start,
      scrapedAt,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scrape failed";
    return {
      url: input.url,
      finalUrl: input.url,
      status: "error",
      error: message,
      detectedStack: [],
      extractionEngine: "none",
      summary: message,
      records: [],
      priceRange: null,
      durationMs: Date.now() - start,
      scrapedAt,
    };
  }
}

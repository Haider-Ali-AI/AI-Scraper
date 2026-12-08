import { FetchedPage } from "../types";
import { parseHtmlContent } from "./htmlParser";

export interface HttpFetchOptions {
  url: string;
  cssSelector?: string;
  timeoutMs?: number;
  forceApi?: boolean;
}

const DEFAULT_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
};

export async function fetchViaHttp(
  options: HttpFetchOptions
): Promise<{ page: FetchedPage; looksLikeSpaShell: boolean; spaReason?: string }> {
  const start = Date.now();
  const timeoutMs = options.timeoutMs ?? 15000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(options.url, {
      method: "GET",
      headers: options.forceApi
        ? { ...DEFAULT_HEADERS, Accept: "application/json, text/plain, */*" }
        : DEFAULT_HEADERS,
      redirect: "follow",
      signal: controller.signal,
    });

    const contentType = response.headers.get("content-type") || "text/html";
    const bodyText = await response.text();
    const duration = Date.now() - start;

    // Fail fast on non-2xx HTTP errors that are not bot-block status codes (404, 400, 410, 500, etc.)
    if (
      response.status >= 400 &&
      response.status !== 403 &&
      response.status !== 429 &&
      response.status !== 503
    ) {
      throw new Error(
        `Target URL returned HTTP ${response.status}${
          response.statusText ? ` ${response.statusText}` : ""
        }. Verify the URL is valid and publicly accessible.`
      );
    }

    // Tier 1: JSON / API response
    const trimmed = bodyText.trim();
    const isJson =
      contentType.includes("application/json") ||
      contentType.includes("+json") ||
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"));

    if (isJson) {
      let parsedJson: unknown = null;
      try {
        parsedJson = JSON.parse(trimmed);
      } catch {
        parsedJson = null;
      }

      if (parsedJson !== null) {
        return {
          page: {
            url: options.url,
            finalUrl: response.url || options.url,
            statusCode: response.status,
            contentType,
            engineUsed: "api",
            escalatedToBrowser: false,
            detectedStack: ["REST / JSON API"],
            title: `JSON Endpoint (${new URL(options.url).hostname})`,
            description: "Direct JSON API response",
            textContent: JSON.stringify(parsedJson, null, 2).slice(0, 45000),
            tables: [],
            structuredData: [parsedJson],
            rawJson: parsedJson,
            linksCount: 0,
            fetchDurationMs: duration,
            blocked: response.status === 403 || response.status === 429,
            blockReason:
              response.status === 403 || response.status === 429
                ? `API returned HTTP ${response.status}`
                : undefined,
          },
          looksLikeSpaShell: false,
        };
      }
    }

    // Tier 2: Static / SSR HTML via Cheerio
    const parsed = parseHtmlContent(bodyText, options.cssSelector, response.status);

    return {
      page: {
        url: options.url,
        finalUrl: response.url || options.url,
        statusCode: response.status,
        contentType,
        engineUsed: "http",
        escalatedToBrowser: false,
        detectedStack: parsed.detectedStack,
        title: parsed.title,
        description: parsed.description,
        textContent: parsed.textContent,
        tables: parsed.tables,
        structuredData: parsed.structuredData,
        linksCount: parsed.linksCount,
        fetchDurationMs: duration,
        blocked: parsed.blocked,
        blockReason: parsed.blockReason,
      },
      looksLikeSpaShell: parsed.looksLikeSpaShell,
      spaReason: parsed.spaReason,
    };
  } finally {
    clearTimeout(timer);
  }
}

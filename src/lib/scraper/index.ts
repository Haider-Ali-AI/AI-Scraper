import { FetchedPage, ScrapeStrategy } from "../types";
import { validateScrapeUrl } from "./urlGuard";
import { fetchViaHttp } from "./httpFetcher";
import { fetchViaBrowser } from "./browserFetcher";

export interface MultiStackFetchOptions {
  url: string;
  strategy: ScrapeStrategy;
  cssSelector?: string;
  waitForSelector?: string;
  timeoutMs?: number;
}

export async function fetchTargetPage(
  options: MultiStackFetchOptions
): Promise<FetchedPage> {
  const validatedUrl = await validateScrapeUrl(options.url);
  const urlString = validatedUrl.toString();

  if (options.strategy === "api") {
    const { page } = await fetchViaHttp({
      url: urlString,
      cssSelector: options.cssSelector,
      timeoutMs: options.timeoutMs,
      forceApi: true,
    });
    return page;
  }

  if (options.strategy === "browser") {
    return fetchViaBrowser({
      url: urlString,
      cssSelector: options.cssSelector,
      waitForSelector: options.waitForSelector,
      timeoutMs: options.timeoutMs,
      escalated: false,
    });
  }

  // "http" or "auto": try fast HTTP/API tier first
  const httpResult = await fetchViaHttp({
    url: urlString,
    cssSelector: options.cssSelector,
    timeoutMs: options.timeoutMs,
  });

  if (options.strategy === "http") {
    return httpResult.page;
  }

  // Auto-escalation: if SPA shell or user explicitly asked for waitForSelector, switch to headless browser
  const shouldEscalate =
    !httpResult.page.blocked &&
    httpResult.page.engineUsed !== "api" &&
    (httpResult.looksLikeSpaShell || Boolean(options.waitForSelector?.trim()));

  if (shouldEscalate) {
    try {
      return await fetchViaBrowser({
        url: urlString,
        cssSelector: options.cssSelector,
        waitForSelector: options.waitForSelector,
        timeoutMs: options.timeoutMs,
        escalated: true,
        escalationReason:
          httpResult.spaReason || "waitForSelector requested for dynamic DOM",
      });
    } catch (browserError) {
      // Fall back gracefully to HTTP snapshot with a note if browser isn't available
      return {
        ...httpResult.page,
        escalationReason: `Browser escalation skipped: ${
          browserError instanceof Error ? browserError.message : "unavailable"
        }`,
      };
    }
  }

  return httpResult.page;
}

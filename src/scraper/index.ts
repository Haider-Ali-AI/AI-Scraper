import { ScraperSession } from "./httpClient";
import { renderWithBrowser } from "./browserSession";
import { parseResponse, detectBlock } from "./parser";
import { assertAllowedTarget } from "./config";
import type { ParsedPage, ScrapeResult } from "./types";

export * from "./types";
export { ScraperSession } from "./httpClient";

export interface PageOutcome {
  result: ScrapeResult;
  parsed: ParsedPage;
}

/** Fetch via got-scraping; if the page needs JS, render with Playwright, then reuse its cookies. */
export async function scrapePage(
  session: ScraperSession,
  url: string,
  allowBrowser = true
): Promise<PageOutcome> {
  let result = await session.get(url);
  let parsed = parseResponse(result.body, result.contentType);

  if (allowBrowser && parsed.jsRequired && !result.blocked) {
    assertAllowedTarget(url);
    const start = Date.now();
    const rendered = await renderWithBrowser(url, session.proxyUrl);
    await session.importCookies(rendered.cookies);
    const blockReason = detectBlock(rendered.status, rendered.html);
    result = {
      url,
      status: rendered.status,
      via: "browser",
      contentType: "text/html",
      body: rendered.html,
      blocked: Boolean(blockReason),
      blockReason,
      durationMs: Date.now() - start,
    };
    parsed = parseResponse(rendered.html, "text/html");
  }
  return { result, parsed };
}

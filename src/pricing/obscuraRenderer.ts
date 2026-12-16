import { chromium, type Browser, type Page } from "playwright";
import { getObscuraCdpUrl, getObscuraTimeoutMs, isObscuraEnabled } from "./config";

/**
 * Render a JS-heavy venue SPA via Obscura's CDP endpoint.
 * Returns null immediately if OBSCURA_ENABLED !== 'true' or if Obscura is unreachable/times out.
 */
export async function renderPageWithObscura(url: string): Promise<string | null> {
  if (!isObscuraEnabled()) return null;

  const cdpUrl = getObscuraCdpUrl();
  const timeout = getObscuraTimeoutMs();
  let browser: Browser | null = null;
  let page: Page | null = null;

  try {
    browser = await chromium.connectOverCDP(cdpUrl, { timeout });
    page = await browser.newPage();

    try {
      await page.goto(url, { waitUntil: "networkidle", timeout });
    } catch {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    }

    return await page.content();
  } catch (err) {
    console.warn(
      `[obscuraRenderer] Failed to render ${url} via ${cdpUrl}:`,
      err instanceof Error ? err.message : err
    );
    return null;
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}


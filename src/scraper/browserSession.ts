import { chromium } from "playwright";
import { getProxyUrl } from "./config";
import type { SerializedCookie } from "./types";

function toPlaywrightProxy(proxyUrl: string) {
  const u = new URL(proxyUrl);
  return {
    server: `${u.protocol}//${u.host}`,
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
  };
}

/**
 * Render a JS-dependent page using the same proxy as the HTTP session and
 * return the HTML plus cookies for hand-off to got-scraping.
 */
export async function renderWithBrowser(
  url: string,
  proxyUrl: string | undefined = getProxyUrl()
): Promise<{ html: string; cookies: SerializedCookie[]; status: number }> {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      proxy: proxyUrl ? toPlaywrightProxy(proxyUrl) : undefined,
    });
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
    const html = await page.content();
    const cookies = (await context.cookies()).map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      expires: c.expires,
      httpOnly: c.httpOnly,
      secure: c.secure,
    }));
    return { html, cookies, status: response?.status() ?? 0 };
  } finally {
    await browser.close();
  }
}

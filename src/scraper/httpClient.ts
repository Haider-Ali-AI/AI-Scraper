import { gotScraping } from "got-scraping";
import { CookieJar, Cookie } from "tough-cookie";
import {
  assertAllowedTarget,
  getProxyUrl,
  DELAY_MIN_MS,
  DELAY_MAX_MS,
  MAX_RETRIES,
  BACKOFF_BASE_MS,
} from "./config";
import { detectBlock } from "./parser";
import type { ScrapeResult, SerializedCookie } from "./types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = () => DELAY_MIN_MS + Math.random() * (DELAY_MAX_MS - DELAY_MIN_MS);

/**
 * One session = one CookieJar = one proxy URL. The proxy is fixed for the
 * session lifetime; create a new session to change IP.
 */
export class ScraperSession {
  readonly cookieJar = new CookieJar();
  readonly proxyUrl: string | undefined;
  private requestCount = 0;

  constructor(proxyUrl: string | undefined = getProxyUrl()) {
    this.proxyUrl = proxyUrl;
  }

  async importCookies(cookies: SerializedCookie[]): Promise<void> {
    for (const c of cookies) {
      const cookie = new Cookie({
        key: c.name,
        value: c.value,
        domain: c.domain.replace(/^\./, ""),
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        expires: c.expires > 0 ? new Date(c.expires * 1000) : "Infinity",
      });
      const scheme = c.secure ? "https" : "http";
      await this.cookieJar.setCookie(
        cookie,
        `${scheme}://${c.domain.replace(/^\./, "")}${c.path}`
      );
    }
  }

  async get(rawUrl: string): Promise<ScrapeResult> {
    const url = assertAllowedTarget(rawUrl).toString();
    const start = Date.now();

    for (let attempt = 0; ; attempt++) {
      if (this.requestCount++ > 0) await sleep(jitter());

      const res = await gotScraping({
        url,
        proxyUrl: this.proxyUrl,
        cookieJar: this.cookieJar,
        headerGeneratorOptions: {
          browsers: [{ name: "chrome", minVersion: 110 }],
          operatingSystems: ["windows", "macos"],
          devices: ["desktop"],
          locales: ["en-US"],
        },
        throwHttpErrors: false,
        followRedirect: true,
        timeout: { request: 30000 },
        retry: { limit: 0 },
      });

      const retryable = res.statusCode === 429 || res.statusCode === 503;
      if (retryable && attempt < MAX_RETRIES) {
        const retryAfter = Number(res.headers["retry-after"]) * 1000;
        const backoff = BACKOFF_BASE_MS * 2 ** attempt + Math.random() * 1000;
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : backoff);
        continue;
      }

      const body = res.body.toString();
      const blockReason = detectBlock(res.statusCode, body);
      return {
        url: res.url || url,
        status: res.statusCode,
        via: "http",
        contentType: String(res.headers["content-type"] || ""),
        body,
        blocked: Boolean(blockReason),
        blockReason,
        durationMs: Date.now() - start,
      };
    }
  }
}

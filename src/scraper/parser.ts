import * as cheerio from "cheerio";
import type { ParsedPage } from "./types";

const BLOCK_PATTERNS = [
  /captcha/i,
  /access denied/i,
  /verify you are (a )?human/i,
  /just a moment/i,
  /unusual traffic/i,
];

export function detectBlock(status: number, body: string): string | undefined {
  if (status === 403 || status === 429 || status === 503) return `HTTP ${status}`;
  const hit = BLOCK_PATTERNS.find((p) => p.test(body.slice(0, 5000)));
  return hit ? `Challenge page matched ${hit}` : undefined;
}

export function parseResponse(body: string, contentType: string): ParsedPage {
  const trimmed = body.trim();
  if (contentType.includes("json") || /^[[{]/.test(trimmed)) {
    try {
      return {
        title: "JSON",
        json: JSON.parse(trimmed),
        links: [],
        textSnippet: trimmed.slice(0, 500),
        jsRequired: false,
      };
    } catch {
      /* fall through to HTML */
    }
  }
  const $ = cheerio.load(body);
  const text = $("body").text().replace(/\s+/g, " ").trim();
  const links = $("a[href]")
    .map((_, el) => $(el).attr("href") || "")
    .get()
    .filter(Boolean);
  const hasRoot = $("#__next, #root, #app, #__nuxt").length > 0;
  return {
    title: $("title").first().text().trim(),
    links,
    textSnippet: text.slice(0, 500),
    jsRequired: text.length < 200 && (hasRoot || $("script").length > 3),
  };
}

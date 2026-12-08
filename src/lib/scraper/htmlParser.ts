import * as cheerio from "cheerio";
import { ExtractedTable } from "../types";

export interface ParsedHtmlSnapshot {
  title: string;
  description: string;
  textContent: string;
  tables: ExtractedTable[];
  structuredData: unknown[];
  detectedStack: string[];
  linksCount: number;
  looksLikeSpaShell: boolean;
  spaReason?: string;
  blocked: boolean;
  blockReason?: string;
}

const ANTI_BOT_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /just a moment\.\.\./i, reason: "Cloudflare challenge page detected" },
  { pattern: /cf-browser-verification|challenges\.cloudflare\.com/i, reason: "Cloudflare anti-bot verification required" },
  { pattern: /verify you are human|are you a robot/i, reason: "Human verification / CAPTCHA gate detected" },
  { pattern: /g-recaptcha|h-captcha|cf-turnstile/i, reason: "CAPTCHA challenge detected on target page" },
  { pattern: /access denied.*akamai|reference #\d+\.\w+/i, reason: "WAF / Access Denied block detected" },
  { pattern: /perimeterx|px-captcha/i, reason: "PerimeterX bot protection detected" },
];

export function detectTechStack(html: string, $: cheerio.CheerioAPI): string[] {
  const stack = new Set<string>();

  if ($("#__NEXT_DATA__").length > 0 || html.includes("/_next/static/")) stack.add("Next.js");
  if ($("#__NUXT__").length > 0 || html.includes("__NUXT__") || html.includes("/_nuxt/")) stack.add("Nuxt / Vue");
  if ($("[data-reactroot], #root, #react-root").length > 0 || html.includes("react-dom")) stack.add("React");
  if ($("[ng-version], app-root").length > 0) stack.add("Angular");
  if (html.includes("svelte") || html.includes("__sveltekit")) stack.add("SvelteKit");
  if (html.includes("wp-content") || html.includes("wp-includes")) stack.add("WordPress");
  if (html.includes("cdn.shopify.com") || html.includes("Shopify.theme")) stack.add("Shopify");
  if (html.includes("webflow.com")) stack.add("Webflow");
  if ($('script[type="application/ld+json"]').length > 0) stack.add("JSON-LD");
  if ($("table").length > 0) stack.add("HTML Tables");

  if (stack.size === 0) stack.add("Static / SSR HTML");
  return Array.from(stack);
}

export function parseHtmlContent(
  html: string,
  cssSelector?: string,
  statusCode = 200
): ParsedHtmlSnapshot {
  const $ = cheerio.load(html);
  const detectedStack = detectTechStack(html, $);

  const title = $("title").first().text().trim() || $("h1").first().text().trim() || "";
  const description =
    $('meta[name="description"]').attr("content")?.trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    "";

  // Check anti-bot / CAPTCHA pages cleanly (never attempt to bypass)
  let blocked = false;
  let blockReason: string | undefined;
  if (statusCode === 403 || statusCode === 429 || statusCode === 503) {
    for (const rule of ANTI_BOT_PATTERNS) {
      if (rule.pattern.test(html) || rule.pattern.test(title)) {
        blocked = true;
        blockReason = `${rule.reason} (HTTP ${statusCode})`;
        break;
      }
    }
    if (!blocked && (statusCode === 403 || statusCode === 429)) {
      blocked = true;
      blockReason = `Target site blocked automated access (HTTP ${statusCode} — WAF / bot protection).`;
    }
  } else if (statusCode >= 200 && statusCode < 300) {
    // Even on 200, check title/short body for explicit challenge pages
    if (/just a moment|attention required|access denied|verify you are human|pardon the interruption/i.test(title)) {
      blocked = true;
      blockReason = `Target site returned an access/verification gate ("${title}")`;
    }
  }

  // Extract JSON-LD & embedded framework hydration payloads before stripping scripts
  const structuredData: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html()?.trim();
    if (!raw) return;
    try {
      structuredData.push(JSON.parse(raw));
    } catch {
      // Ignore malformed JSON-LD
    }
  });

  const nextDataRaw = $("#__NEXT_DATA__").html()?.trim();
  if (nextDataRaw) {
    try {
      const parsedNext = JSON.parse(nextDataRaw);
      if (parsedNext?.props?.pageProps) {
        structuredData.push({ __nextPageProps: parsedNext.props.pageProps });
      }
    } catch {
      // Ignore
    }
  }

  const linksCount = $("a[href]").length;

  // Scope extraction if user provided a CSS selector
  const scope = cssSelector?.trim() ? $(cssSelector.trim()) : $("body");
  const effectiveScope = scope.length > 0 ? scope : $("body");

  // Extract structured tables before cleaning text
  const tables: ExtractedTable[] = [];
  effectiveScope.find("table").each((_, tableEl) => {
    const headers: string[] = [];
    const rows: string[][] = [];

    $(tableEl)
      .find("thead tr")
      .first()
      .find("th, td")
      .each((__, cell) => {
        headers.push($(cell).text().replace(/\s+/g, " ").trim());
      });

    const rowEls =
      $(tableEl).find("tbody tr").length > 0
        ? $(tableEl).find("tbody tr")
        : $(tableEl).find("tr");

    rowEls.each((rowIndex, trEl) => {
      const cells: string[] = [];
      $(trEl)
        .find("th, td")
        .each((__, cell) => {
          cells.push($(cell).text().replace(/\s+/g, " ").trim());
        });

      if (cells.length === 0 || cells.every((c) => !c)) return;

      if (headers.length === 0 && rowIndex === 0) {
        headers.push(...cells);
      } else {
        rows.push(cells);
      }
    });

    if (rows.length > 0) {
      tables.push({ headers, rows: rows.slice(0, 120) });
    }
  });

  // Remove non-content elements for clean, low-token LLM/heuristic text
  effectiveScope.find("script, style, noscript, svg, iframe, canvas, template").remove();
  if (!cssSelector?.trim()) {
    effectiveScope.find("nav, footer, header").remove();
  }

  const rawText = effectiveScope
    .text()
    .replace(/\r/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Detect client-side SPA shells that need headless browser rendering
  let looksLikeSpaShell = false;
  let spaReason: string | undefined;

  const hasSpaRoot =
    $("#root, #app, #__next, #__nuxt, app-root").length > 0 ||
    html.includes("enable JavaScript") ||
    html.includes("You need to enable JavaScript");

  if (!blocked) {
    if (rawText.length < 280 && hasSpaRoot) {
      looksLikeSpaShell = true;
      spaReason = "Minimal static text inside SPA root container — requires JS execution";
    } else if (/you need to enable javascript|please enable javascript/i.test(rawText)) {
      looksLikeSpaShell = true;
      spaReason = "Page explicitly requires JavaScript rendering";
    } else if (cssSelector?.trim() && scope.length === 0) {
      looksLikeSpaShell = true;
      spaReason = `Target selector "${cssSelector.trim()}" not present in static HTML`;
    }
  }

  return {
    title,
    description,
    textContent: rawText.slice(0, 45000),
    tables: tables.slice(0, 12),
    structuredData: structuredData.slice(0, 6),
    detectedStack,
    linksCount,
    looksLikeSpaShell,
    spaReason,
    blocked,
    blockReason,
  };
}

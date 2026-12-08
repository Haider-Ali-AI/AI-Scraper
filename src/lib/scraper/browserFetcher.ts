import fs from "fs";
import { FetchedPage } from "../types";
import { parseHtmlContent } from "./htmlParser";

export interface BrowserFetchOptions {
  url: string;
  cssSelector?: string;
  waitForSelector?: string;
  timeoutMs?: number;
  escalated?: boolean;
  escalationReason?: string;
}

function findLocalChromePath(): string | null {
  if (process.env.CHROME_EXECUTABLE_PATH && fs.existsSync(process.env.CHROME_EXECUTABLE_PATH)) {
    return process.env.CHROME_EXECUTABLE_PATH;
  }

  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function isBrowserEngineAvailable(): Promise<{
  available: boolean;
  mode: "remote-ws" | "sparticuz-chromium" | "local-chrome" | "unavailable";
}> {
  if (process.env.BROWSER_WS_ENDPOINT) {
    return { available: true, mode: "remote-ws" };
  }
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.platform === "linux") {
    return { available: true, mode: "sparticuz-chromium" };
  }
  if (findLocalChromePath()) {
    return { available: true, mode: "local-chrome" };
  }
  return { available: false, mode: "unavailable" };
}

export async function fetchViaBrowser(options: BrowserFetchOptions): Promise<FetchedPage> {
  const start = Date.now();
  const timeoutMs = options.timeoutMs ?? 28000;
  const puppeteer = await import("puppeteer-core");

  let browser;
  const remoteWs = process.env.BROWSER_WS_ENDPOINT;

  if (remoteWs) {
    browser = await puppeteer.default.connect({ browserWSEndpoint: remoteWs });
  } else {
    const isServerless = Boolean(
      process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
    );

    if (isServerless) {
      const chromium = await import("@sparticuz/chromium");
      const executablePath = await chromium.default.executablePath();
      browser = await puppeteer.default.launch({
        args: chromium.default.args,
        executablePath,
        headless: true,
        defaultViewport: { width: 1366, height: 900 },
      });
    } else {
      const localChrome = findLocalChromePath();
      if (!localChrome) {
        throw new Error(
          "No local Chrome/Edge found and BROWSER_WS_ENDPOINT is not set. Install Chrome/Edge or set CHROME_EXECUTABLE_PATH."
        );
      }
      browser = await puppeteer.default.launch({
        executablePath: localChrome,
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
        defaultViewport: { width: 1366, height: 900 },
      });
    }
  }

  try {
    const page = await browser.newPage();
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36"
    );

    // Block heavy binary assets to stay fast and memory-efficient on Vercel
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const type = req.resourceType();
      if (type === "image" || type === "media" || type === "font") {
        req.abort().catch(() => {});
      } else {
        req.continue().catch(() => {});
      }
    });

    const response = await page.goto(options.url, {
      waitUntil: "networkidle2",
      timeout: timeoutMs,
    });

    if (options.waitForSelector?.trim()) {
      await page
        .waitForSelector(options.waitForSelector.trim(), { timeout: 8000 })
        .catch(() => {});
    }

    // Small settle delay for client-side hydration
    await new Promise((r) => setTimeout(r, 600));

    const html = await page.content();
    const finalUrl = page.url() || options.url;
    const statusCode = response?.status() ?? 200;
    const contentType = response?.headers()["content-type"] || "text/html";

    if (
      statusCode >= 400 &&
      statusCode !== 403 &&
      statusCode !== 429 &&
      statusCode !== 503
    ) {
      throw new Error(
        `Target URL returned HTTP ${statusCode}. Verify the URL is valid and publicly accessible.`
      );
    }

    const parsed = parseHtmlContent(html, options.cssSelector, statusCode);

    return {
      url: options.url,
      finalUrl,
      statusCode,
      contentType,
      engineUsed: "browser",
      escalatedToBrowser: Boolean(options.escalated),
      escalationReason: options.escalationReason,
      detectedStack: Array.from(new Set([...parsed.detectedStack, "Headless Chromium"])),
      title: parsed.title,
      description: parsed.description,
      textContent: parsed.textContent,
      tables: parsed.tables,
      structuredData: parsed.structuredData,
      linksCount: parsed.linksCount,
      fetchDurationMs: Date.now() - start,
      blocked: parsed.blocked,
      blockReason: parsed.blockReason,
    };
  } finally {
    if (remoteWs) {
      await browser.disconnect().catch(() => {});
    } else {
      await browser.close().catch(() => {});
    }
  }
}

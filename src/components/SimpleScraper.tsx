"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Download, ExternalLink, Loader2, Plus, X } from "lucide-react";
import { AIProviderType, ScrapeResult, ScrapeStrategy } from "@/lib/types";
import { recordsToCsv, resultToMarkdown } from "@/lib/export/exporters";
import {
  formatPriceRange,
  formatRelativeTime,
  getPriceBadge,
  PriceRangeLike,
} from "@/lib/priceFormat";

const DEFAULT_TAGS = [
  "name",
  "priceRange",
  "minPrice",
  "maxPrice",
  "currency",
  "date",
  "venue",
];

function triggerDownload(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function SimpleScraper() {
  const [serverHealth, setServerHealth] = useState<{
    aiProvider: string;
    ticketmasterApiConfigured?: boolean;
    seatgeekConfigured?: boolean;
  } | null>(null);
  const [url, setUrl] = useState("");
  const [prompt, setPrompt] = useState(
    "Extract event/item name, priceRange (min and max price), currency, date, venue, and any key details."
  );
  const [tags, setTags] = useState<string[]>(DEFAULT_TAGS);
  const [tagInput, setTagInput] = useState("");
  const [htmlTagSelector, setHtmlTagSelector] = useState("");
  const [technique, setTechnique] = useState<ScrapeStrategy>("auto");
  const [enablePriceRangeWorkflow, setEnablePriceRangeWorkflow] = useState(true);

  const [showSettings, setShowSettings] = useState(false);
  const [aiProvider, setAiProvider] = useState<AIProviderType>("auto");
  const [aiApiKey, setAiApiKey] = useState("");
  const [aiModel, setAiModel] = useState("");
  const [seatgeekClientId, setSeatgeekClientId] = useState("");
  const [ticketmasterApiKey, setTicketmasterApiKey] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ScrapeResult | null>(null);
  const [viewMode, setViewMode] = useState<"table" | "json">("table");
  const [priceSort, setPriceSort] = useState<"none" | "asc" | "desc">("none");
  const [includeTbaPrices, setIncludeTbaPrices] = useState(true);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.aiProvider) setServerHealth(d);
      })
      .catch(() => {});
  }, []);

  const addTag = () => {
    const cleaned = tagInput
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t && !tags.includes(t));
    if (cleaned.length > 0) {
      setTags([...tags, ...cleaned]);
    }
    setTagInput("");
  };

  const removeTag = (tag: string) => {
    setTags(tags.filter((t) => t !== tag));
  };

  const handleScrape = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);

    if (!url.trim()) {
      setError("Please enter a valid URL to scrape.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          prompt: prompt.trim(),
          tags,
          htmlTagSelector: htmlTagSelector.trim() || undefined,
          technique,
          enablePriceRangeWorkflow,
          aiConfig: {
            provider: aiProvider,
            apiKey: aiApiKey.trim() || undefined,
            model: aiModel.trim() || undefined,
          },
          integrations: {
            seatgeekClientId: seatgeekClientId.trim() || undefined,
            ticketmasterApiKey: ticketmasterApiKey.trim() || undefined,
          },
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Scrape failed");
      }

      const scrapeResult = data.result as ScrapeResult;
      if (scrapeResult.status === "error") {
        setError(scrapeResult.error || "Failed to fetch URL.");
        setResult(null);
      } else {
        setResult(scrapeResult);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to scrape URL");
    } finally {
      setLoading(false);
    }
  };

  const columns = useMemo(() => {
    if (!result || result.records.length === 0) return [];
    return Array.from(
      result.records.reduce((set, row) => {
        Object.keys(row).forEach((k) => set.add(k));
        return set;
      }, new Set<string>())
    );
  }, [result]);

  const displayedRecords = useMemo(() => {
    if (!result) return [];
    const getMinPrice = (row: Record<string, string | number | boolean | null>): number | null => {
      const val = row.minPrice ?? row.min_price;
      if (typeof val === "number" && Number.isFinite(val)) return val;
      if (typeof val === "string") {
        const parsed = Number.parseFloat(val.replace(/[^0-9.]/g, ""));
        return Number.isFinite(parsed) ? parsed : null;
      }
      return null;
    };

    const filtered = includeTbaPrices
      ? result.records
      : result.records.filter((row) => getMinPrice(row) !== null);

    if (priceSort === "none") return filtered;

    return [...filtered].sort((a, b) => {
      const pa = getMinPrice(a);
      const pb = getMinPrice(b);
      if (pa === null && pb === null) return 0;
      if (pa === null) return 1;
      if (pb === null) return -1;
      return priceSort === "asc" ? pa - pb : pb - pa;
    });
  }, [result, includeTbaPrices, priceSort]);

  const safeSlug = useMemo(() => {
    if (!result) return "scrape-data";
    try {
      return new URL(result.finalUrl).hostname.replace(/[^a-z0-9.-]/gi, "_");
    } catch {
      return "scrape-data";
    }
  }, [result]);

  const priceStripStyle = useMemo(() => {
    const src = result?.priceRange?.source;
    if (!src || src === "unavailable") {
      return {
        wrapper: "bg-slate-100 border-slate-200",
        label: "PriceRange",
      };
    }
    if (src.startsWith("direct")) {
      return {
        wrapper: "bg-emerald-50 border-emerald-200",
        label: "Verified PriceRange",
      };
    }
    if (src.startsWith("cross-market")) {
      return {
        wrapper: "bg-sky-50 border-sky-200",
        label: "Live Market PriceRange",
      };
    }
    return {
      wrapper: "bg-amber-50 border-amber-200",
      label: "Estimated PriceRange (Predicted)",
    };
  }, [result]);

  return (
    <main className="max-w-4xl mx-auto px-4 py-10 space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold text-slate-900">
            AI Web Scraper
          </h1>
          <p className="text-sm text-slate-600">
            General-purpose scraper for any webpage or API — extract custom tags via AI prompt, with{" "}
            <code className="text-xs bg-slate-200/70 px-1 py-0.5 rounded">priceRange</code>{" "}
            retrieval &amp; prediction.
          </p>
        </div>
        {serverHealth && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="px-2.5 py-1 rounded-full border border-slate-200 bg-white text-slate-600">
              AI:{" "}
              <strong className="text-slate-900">
                {serverHealth.aiProvider === "heuristic"
                  ? "none"
                  : serverHealth.aiProvider}
              </strong>
            </span>
            <span className="px-2.5 py-1 rounded-full border border-slate-200 bg-white text-slate-600">
              TM API:{" "}
              <strong className="text-slate-900">
                {serverHealth.ticketmasterApiConfigured ? "ready" : "not set"}
              </strong>
            </span>
            <span className="px-2.5 py-1 rounded-full border border-slate-200 bg-white text-slate-600">
              SeatGeek:{" "}
              <strong className="text-slate-900">
                {serverHealth.seatgeekConfigured ? "ready" : "not set"}
              </strong>
            </span>
          </div>
        )}
      </header>

      <form
        onSubmit={handleScrape}
        className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5"
      >
        <div className="space-y-1.5">
          <label
            htmlFor="scrape-url"
            className="block text-sm font-medium text-slate-800"
          >
            Target URL
          </label>
          <input
            id="scrape-url"
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.ticketmaster.com/... or any webpage / API URL"
            className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-500"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="ai-prompt"
            className="block text-sm font-medium text-slate-800"
          >
            AI Prompt
          </label>
          <textarea
            id="ai-prompt"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe any fields or data you want extracted..."
            className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-500"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-800">
              Tags / Fields to Extract
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addTag();
                  }
                }}
                placeholder="Add any tag (e.g. artist, genre, rating)"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:border-slate-500"
              />
              <button
                type="button"
                onClick={addTag}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-xs text-slate-700"
                >
                  {tag}
                  <button
                    type="button"
                    onClick={() => removeTag(tag)}
                    aria-label={`Remove ${tag}`}
                    className="text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="html-tags"
              className="block text-sm font-medium text-slate-800"
            >
              HTML / CSS Tag Filter{" "}
              <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <input
              id="html-tags"
              type="text"
              value={htmlTagSelector}
              onChange={(e) => setHtmlTagSelector(e.target.value)}
              placeholder="e.g. main, table, .event-card, article"
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono focus:outline-none focus:border-slate-500"
            />
            <p className="text-xs text-slate-500">
              Leave blank to scan the full page, or restrict scraping to specific HTML tags/selectors.
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-slate-800">
            Scraping Technique
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                { id: "auto", label: "Auto (All Stacks)", desc: "HTTP + SPA fallback" },
                { id: "http", label: "HTTP / HTML", desc: "Static & SSR sites" },
                { id: "browser", label: "Headless Browser", desc: "React / Vue / JS SPAs" },
                { id: "api", label: "JSON API", desc: "Direct REST / JSON" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTechnique(opt.id)}
                className={`text-left p-2.5 rounded-lg border transition-colors ${
                  technique === opt.id
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                }`}
              >
                <div className="text-xs font-semibold">{opt.label}</div>
                <div
                  className={`text-[11px] ${
                    technique === opt.id ? "text-slate-300" : "text-slate-500"
                  }`}
                >
                  {opt.desc}
                </div>
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={enablePriceRangeWorkflow}
            onChange={(e) => setEnablePriceRangeWorkflow(e.target.checked)}
            className="mt-0.5 rounded border-slate-300"
          />
          <div className="text-xs">
            <span className="font-medium text-slate-800">
              Enable PriceRange Retrieval &amp; Prediction Workflow
            </span>
            <p className="text-slate-500 mt-0.5">
              Waterfall: JSON-LD / Hydration → Page DOM → Cross-Market SeatGeek API (if key set) → AI / Parametric prediction (only when real event parameters exist).
            </p>
          </div>
        </label>

        <div className="pt-1 border-t border-slate-100">
          <button
            type="button"
            onClick={() => setShowSettings(!showSettings)}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline underline-offset-2"
          >
            {showSettings ? "Hide" : "Configure"} Optional API Keys (AI / SeatGeek / Ticketmaster)
          </button>

          {showSettings && (
            <div className="mt-3 space-y-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    AI Provider
                  </label>
                  <select
                    value={aiProvider}
                    onChange={(e) => setAiProvider(e.target.value as AIProviderType)}
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="auto">Auto (Env Var / Heuristic)</option>
                    <option value="groq">Groq (openai/gpt-oss-20b — fast &amp; low tokens)</option>
                    <option value="gemini">Google Gemini</option>
                    <option value="openai">OpenAI / Compatible</option>
                    <option value="anthropic">Anthropic Claude</option>
                    <option value="heuristic">Heuristic Only (No Key)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    AI API Key (optional)
                  </label>
                  <input
                    type="password"
                    value={aiApiKey}
                    onChange={(e) => setAiApiKey(e.target.value)}
                    placeholder="Uses .env if blank"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Model (optional)
                  </label>
                  <input
                    type="text"
                    value={aiModel}
                    onChange={(e) => setAiModel(e.target.value)}
                    placeholder="e.g. openai/gpt-oss-20b"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200/80">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    SeatGeek Client ID{" "}
                    <span className="font-normal text-slate-400">(live market priceRange lookup)</span>
                  </label>
                  <input
                    type="password"
                    value={seatgeekClientId}
                    onChange={(e) => setSeatgeekClientId(e.target.value)}
                    placeholder="Optional (or SEATGEEK_CLIENT_ID env)"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Ticketmaster API Key{" "}
                    <span className="font-normal text-slate-400">(event metadata enrichment)</span>
                  </label>
                  <input
                    type="password"
                    value={ticketmasterApiKey}
                    onChange={(e) => setTicketmasterApiKey(e.target.value)}
                    placeholder="Optional (or TICKETMASTER_API_KEY env)"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-medium transition-colors"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            {loading ? "Scraping..." : "Scrape Now"}
          </button>
        </div>
      </form>

      {/* Hard Error Banner (404, invalid URL, DNS failure, etc.) */}
      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          <strong>Scrape Failed:</strong> {error}
        </div>
      )}

      {/* Results & Downloads */}
      {result && (
        <section className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          {result.status === "blocked" && (
            <div className="px-5 py-3 bg-amber-50 border-b border-amber-200 text-xs text-amber-900">
              <strong>Direct Page Blocked:</strong>{" "}
              {result.error || "Target site gated automated scraping (HTTP 403 / WAF)."}
            </div>
          )}

          <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Extracted Data ({result.records.length} rows)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Technique: <strong>{result.techniqueUsed || "n/a"}</strong>
                {result.escalatedToBrowser ? " (auto-escalated)" : ""} · Extractor:{" "}
                <strong>{result.extractionEngine}</strong> · {result.durationMs}ms
                {result.tokenUsage
                  ? ` · ${result.tokenUsage.totalTokens.toLocaleString()} tokens`
                  : ""}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={result.records.length === 0}
                onClick={() =>
                  triggerDownload(
                    recordsToCsv(result.records),
                    `${safeSlug}.csv`,
                    "text/csv;charset=utf-8;"
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 text-xs font-medium text-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                CSV
              </button>
              <button
                type="button"
                onClick={() =>
                  triggerDownload(
                    JSON.stringify(result, null, 2),
                    `${safeSlug}.json`,
                    "application/json;charset=utf-8;"
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                JSON
              </button>
              <button
                type="button"
                onClick={() =>
                  triggerDownload(
                    resultToMarkdown(result),
                    `${safeSlug}.md`,
                    "text/markdown;charset=utf-8;"
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                Markdown
              </button>

              <div className="ml-1 flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode("table")}
                  className={`px-2.5 py-1 rounded-md ${
                    viewMode === "table"
                      ? "bg-white text-slate-900 shadow-xs font-medium"
                      : "text-slate-600"
                  }`}
                >
                  Table
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("json")}
                  className={`px-2.5 py-1 rounded-md ${
                    viewMode === "json"
                      ? "bg-white text-slate-900 shadow-xs font-medium"
                      : "text-slate-600"
                  }`}
                >
                  JSON
                </button>
              </div>
            </div>
          </div>

          {result.priceRange && (() => {
            const pr = result.priceRange as unknown as PriceRangeLike & {
              notes?: string;
            };
            const formattedPrice = formatPriceRange(pr);
            const isUnavailable = pr.source === "unavailable" || pr.minPrice === null;
            const badge = getPriceBadge(pr);
            const freshness = formatRelativeTime(pr.fetchedAt ?? result.scrapedAt);
            const targetUrl = result.finalUrl || result.url;

            return (
              <div
                className={`px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2 text-xs ${priceStripStyle.wrapper}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`font-semibold ${
                      isUnavailable ? "text-slate-500" : "text-slate-900"
                    }`}
                  >
                    {formattedPrice}
                  </span>
                  {badge && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        badge.variant === "verified"
                          ? "bg-emerald-600 text-white"
                          : "bg-white border border-slate-300 text-slate-700"
                      }`}
                    >
                      {badge.label}
                    </span>
                  )}
                  <span className="text-[11px] text-slate-500">{freshness}</span>
                </div>
                <a
                  href={targetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-900 text-white text-[11px] font-medium hover:bg-slate-800 transition-colors"
                >
                  Buy on Ticketmaster
                  <ExternalLink className="w-3 h-3" />
                </a>
                {pr.notes && (
                  <p className="text-slate-700 w-full">{pr.notes}</p>
                )}
              </div>
            );
          })()}

          <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>{result.summary}</span>
            {result.records.length > 0 && viewMode === "table" && (
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeTbaPrices}
                    onChange={(e) => setIncludeTbaPrices(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Include TBA prices</span>
                </label>
                <select
                  value={priceSort}
                  onChange={(e) =>
                    setPriceSort(e.target.value as "none" | "asc" | "desc")
                  }
                  aria-label="Sort by price"
                  className="px-2 py-1 rounded border border-slate-200 bg-white text-slate-700 text-xs"
                >
                  <option value="none">Sort: Default</option>
                  <option value="asc">Price: Low to High</option>
                  <option value="desc">Price: High to Low</option>
                </select>
              </div>
            )}
          </div>

          {viewMode === "table" ? (
            result.records.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      {columns.map((col) => (
                        <th
                          key={col}
                          className="px-4 py-2.5 font-semibold whitespace-nowrap"
                        >
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {displayedRecords.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/70">
                        {columns.map((col) => (
                          <td
                            key={col}
                            className="px-4 py-2.5 text-slate-800 max-w-xs truncate"
                            title={String(row[col] ?? "")}
                          >
                            {String(row[col] ?? "—")}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-8 text-center text-xs text-slate-500">
                No rows extracted.
              </div>
            )
          ) : (
            <pre className="p-4 text-xs font-mono text-slate-800 bg-slate-50 overflow-x-auto max-h-[460px]">
              {JSON.stringify(result, null, 2)}
            </pre>
          )}
        </section>
      )}
    </main>
  );
}

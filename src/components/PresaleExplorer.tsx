"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Check, Code2, Copy, ExternalLink, KeyRound, Loader2, Moon, Search, Sun, X } from "lucide-react";
import { formatPriceRange, formatRelativeTime, getPriceBadge } from "@/lib/priceFormat";
import type { PresaleEventItem } from "@/app/api/prices/route";

async function safeParseJson<T>(res: Response): Promise<T> {
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    const text = await res.text();
    throw new Error(text.slice(0, 200) || `Server returned HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Request failed with HTTP ${res.status}`);
  }
  return data as T;
}

const US_STATES: Array<{ code: string; name: string }> = [
  { code: "ALL", name: "All US States" },
  { code: "AL", name: "Alabama" }, { code: "AK", name: "Alaska" }, { code: "AZ", name: "Arizona" },
  { code: "AR", name: "Arkansas" }, { code: "CA", name: "California" }, { code: "CO", name: "Colorado" },
  { code: "CT", name: "Connecticut" }, { code: "DE", name: "Delaware" }, { code: "DC", name: "District of Columbia" },
  { code: "FL", name: "Florida" }, { code: "GA", name: "Georgia" }, { code: "HI", name: "Hawaii" },
  { code: "ID", name: "Idaho" }, { code: "IL", name: "Illinois" }, { code: "IN", name: "Indiana" },
  { code: "IA", name: "Iowa" }, { code: "KS", name: "Kansas" }, { code: "KY", name: "Kentucky" },
  { code: "LA", name: "Louisiana" }, { code: "ME", name: "Maine" }, { code: "MD", name: "Maryland" },
  { code: "MA", name: "Massachusetts" }, { code: "MI", name: "Michigan" }, { code: "MN", name: "Minnesota" },
  { code: "MS", name: "Mississippi" }, { code: "MO", name: "Missouri" }, { code: "MT", name: "Montana" },
  { code: "NE", name: "Nebraska" }, { code: "NV", name: "Nevada" }, { code: "NH", name: "New Hampshire" },
  { code: "NJ", name: "New Jersey" }, { code: "NM", name: "New Mexico" }, { code: "NY", name: "New York" },
  { code: "NC", name: "North Carolina" }, { code: "ND", name: "North Dakota" }, { code: "OH", name: "Ohio" },
  { code: "OK", name: "Oklahoma" }, { code: "OR", name: "Oregon" }, { code: "PA", name: "Pennsylvania" },
  { code: "RI", name: "Rhode Island" }, { code: "SC", name: "South Carolina" }, { code: "SD", name: "South Dakota" },
  { code: "TN", name: "Tennessee" }, { code: "TX", name: "Texas" }, { code: "UT", name: "Utah" },
  { code: "VT", name: "Vermont" }, { code: "VA", name: "Virginia" }, { code: "WA", name: "Washington" },
  { code: "WV", name: "West Virginia" }, { code: "WI", name: "Wisconsin" }, { code: "WY", name: "Wyoming" },
];

const CATEGORIES = ["All", "Music", "Sports", "Arts & Theatre"] as const;

export default function PresaleExplorer() {
  const [health, setHealth] = useState<{
    ticketmasterApiConfigured: boolean;
    tmInventoryApiEnabled: boolean;
  } | null>(null);

  const [showKeyModal, setShowKeyModal] = useState(false);
  const [tmApiKey, setTmApiKey] = useState("");
  const [tmInventoryEnabled, setTmInventoryEnabled] = useState(false);

  const [activeTab, setActiveTab] = useState<"search" | "direct">("search");

  // Tab 1: Search US Events
  const [keyword, setKeyword] = useState("");
  const [stateCode, setStateCode] = useState("ALL");
  const [city, setCity] = useState("");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("All");

  // Tab 2: Direct Endpoint Lookup
  const [directInput, setDirectInput] = useState("");
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  // Results & UI state
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<PresaleEventItem[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [expandedJsonIds, setExpandedJsonIds] = useState<Record<string, boolean>>({});
  const [darkMode, setDarkMode] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("theme");
    if (saved === "dark") setDarkMode(true);
  }, []);

  const toggleTheme = () => {
    setDarkMode((prev) => {
      const next = !prev;
      localStorage.setItem("theme", next ? "dark" : "light");
      return next;
    });
  };

  useEffect(() => {
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) {
          setHealth({
            ticketmasterApiConfigured: Boolean(d.ticketmasterApiConfigured),
            tmInventoryApiEnabled: Boolean(d.tmInventoryApiEnabled),
          });
          setTmInventoryEnabled(Boolean(d.tmInventoryApiEnabled));
        }
      })
      .catch(() => {});
  }, []);

  const discoveryConnected = Boolean(tmApiKey.trim()) || Boolean(health?.ticketmasterApiConfigured);
  const inventoryVerified = tmInventoryEnabled;

  const liveEndpointPath = useMemo(() => {
    const val = directInput.trim();
    if (!val) return "/api/price-range?eventId=0A0065733A9DA83D";
    if (/^https?:\/\//i.test(val)) {
      return `/api/price-range?url=${encodeURIComponent(val)}`;
    }
    return `/api/price-range?eventId=${encodeURIComponent(val)}`;
  }, [directInput]);

  const buildHeaders = (): HeadersInit => {
    const headers: Record<string, string> = {};
    if (tmApiKey.trim()) headers["x-ticketmaster-key"] = tmApiKey.trim();
    headers["x-tm-inventory-enabled"] = tmInventoryEnabled ? "true" : "false";
    return headers;
  };

  const handleSearchEvents = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    setHasSearched(true);

    try {
      const params = new URLSearchParams();
      if (keyword.trim()) params.set("keyword", keyword.trim());
      if (stateCode !== "ALL") params.set("stateCode", stateCode);
      if (city.trim()) params.set("city", city.trim());
      if (category !== "All") params.set("classificationName", category);

      const res = await fetch(`/api/prices?${params.toString()}`, {
        headers: buildHeaders(),
      });
      const data = await safeParseJson<{ events?: PresaleEventItem[]; notes?: string[] }>(res);
      setEvents(data.events || []);
      setNotes(data.notes || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to search events");
      setEvents([]);
    } finally {
      setLoading(false);
    }
  };

  const handleDirectLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!directInput.trim()) {
      setError("Enter a Ticketmaster Event ID or Event URL.");
      return;
    }

    setLoading(true);
    setHasSearched(true);
    try {
      const res = await fetch(liveEndpointPath, { headers: buildHeaders() });
      const data = await safeParseJson<{
        eventId?: string | null;
        minPrice: number | null;
        maxPrice: number | null;
        currency: string;
        source: string;
        verified: boolean;
        fetchedAt: string;
      }>(res);
      const rawVal = directInput.trim();
      const resolvedUrl = /^https?:\/\//i.test(rawVal)
        ? rawVal
        : `https://www.ticketmaster.com/event/${encodeURIComponent(data.eventId || rawVal)}`;
      setEvents([
        {
          id: data.eventId || rawVal,
          name: data.eventId ? `Ticketmaster Event ${data.eventId}` : rawVal,
          url: resolvedUrl,
          ticketmasterUrl: resolvedUrl,
          date: null,
          venue: null,
          city: null,
          state: null,
          priceRange: {
            minPrice: data.minPrice,
            maxPrice: data.maxPrice,
            currency: data.currency,
            source: data.source,
            verified: data.verified,
            fetchedAt: data.fetchedAt,
          },
        },
      ]);
      setNotes([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch price range");
      setEvents([]);
    } finally {
      setLoading(false);
    }
  };

  const handleCopyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(liveEndpointPath);
      setCopiedEndpoint(true);
      setTimeout(() => setCopiedEndpoint(false), 1800);
    } catch {
      /* ignore */
    }
  };

  const toggleJson = (id: string) => {
    setExpandedJsonIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className={darkMode ? "min-h-screen bg-slate-950 text-slate-100" : "min-h-screen bg-slate-50 text-slate-900"}>
      <main className="max-w-4xl mx-auto px-4 py-10 space-y-6">
        {/* Header & Status Bar */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className={`text-2xl font-semibold ${darkMode ? "text-white" : "text-slate-900"}`}>
              US Presale Ticket Prices
            </h1>
            <p className={`text-sm ${darkMode ? "text-slate-400" : "text-slate-600"}`}>
              Live presale &amp; primary ticket price ranges across US venues — powered by Ticketmaster API &amp; official venue box office feeds.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle dark or light mode"
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border font-medium ${
                darkMode
                  ? "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {darkMode ? "Light" : "Dark"}
            </button>
          <span
            className={`px-2.5 py-1 rounded-full border ${
              discoveryConnected
                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                : "border-slate-200 bg-white text-slate-600"
            }`}
          >
            Discovery API: {discoveryConnected ? "Connected" : "Not Set"}
          </span>
          <span
            className={`px-2.5 py-1 rounded-full border ${
              inventoryVerified
                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                : "border-amber-200 bg-amber-50 text-amber-700"
            }`}
          >
            Inventory API: {inventoryVerified ? "Verified" : "Pending Approval"}
          </span>
          <span className="px-2.5 py-1 rounded-full border border-emerald-200 bg-emerald-50 text-emerald-700">
            Open-Web &amp; Venue Search: Active
          </span>
          <button
            type="button"
            onClick={() => setShowKeyModal(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium"
          >
            <KeyRound className="w-3 h-3" />
            Configure API Keys
          </button>
        </div>
      </header>

      {/* Configure API Keys Modal */}
      {showKeyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-lg space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Configure API Keys</h2>
              <button
                type="button"
                onClick={() => setShowKeyModal(false)}
                className="text-slate-400 hover:text-slate-600"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  TICKETMASTER_API_KEY
                </label>
                <input
                  type="password"
                  value={tmApiKey}
                  onChange={(e) => setTmApiKey(e.target.value)}
                  placeholder="Optional override (defaults to server .env.local)"
                  className="w-full rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none pt-1">
                <input
                  type="checkbox"
                  checked={tmInventoryEnabled}
                  onChange={(e) => setTmInventoryEnabled(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>
                  <code className="font-mono">TM_INVENTORY_API_ENABLED</code> — Mark Ticketmaster Inventory API as verified
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowKeyModal(false)}
                className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Two-Tab Input Area */}
      <section
        className={`rounded-xl border shadow-sm overflow-hidden ${
          darkMode ? "border-slate-800 bg-slate-900" : "border-slate-200 bg-white"
        }`}
      >
        <div
          className={`flex border-b px-4 pt-2 gap-2 ${
            darkMode ? "border-slate-800 bg-slate-950/60" : "border-slate-200 bg-slate-50"
          }`}
        >
          <button
            type="button"
            onClick={() => setActiveTab("search")}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg border-b-2 transition-colors ${
              activeTab === "search"
                ? darkMode
                  ? "border-emerald-400 text-white bg-slate-900"
                  : "border-slate-900 text-slate-900 bg-white"
                : darkMode
                  ? "border-transparent text-slate-400 hover:text-slate-200"
                  : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            Search US Events
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("direct")}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg border-b-2 transition-colors ${
              activeTab === "direct"
                ? darkMode
                  ? "border-emerald-400 text-white bg-slate-900"
                  : "border-slate-900 text-slate-900 bg-white"
                : darkMode
                  ? "border-transparent text-slate-400 hover:text-slate-200"
                  : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            Direct Endpoint Lookup
          </button>
        </div>

        {activeTab === "search" ? (
          <form onSubmit={handleSearchEvents} className="p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Keyword (Artist, Team, or Event Name)
                </label>
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="e.g., Taylor Swift, Lakers, Hamilton"
                  className="w-full rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  State
                </label>
                <select
                  value={stateCode}
                  onChange={(e) => setStateCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  {US_STATES.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  City (Optional)
                </label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g., Los Angeles, Austin"
                  className="w-full rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Category
                </label>
                <div className="flex flex-wrap gap-2">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                        category === cat
                          ? "bg-slate-900 text-white border-slate-900"
                          : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                Find Presale Prices
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleDirectLookup} className="p-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Public Event / Venue URL or Ticketmaster Event ID
              </label>
              <input
                type="text"
                value={directInput}
                onChange={(e) => setDirectInput(e.target.value)}
                placeholder="e.g., https://www.msg.com/calendar/... or vvG1zZ91234567"
                className="w-full rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
              <code className="font-mono text-slate-700 break-all">
                GET {liveEndpointPath}
              </code>
              <button
                type="button"
                onClick={handleCopyEndpoint}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 shrink-0"
              >
                {copiedEndpoint ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                {copiedEndpoint ? "Copied" : "Copy Endpoint"}
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                Fetch Price Range
              </button>
            </div>
          </form>
        )}
      </section>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Results Display */}
      {hasSearched && !loading && !error && events.length === 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          <p>No events could be retrieved for this query.</p>
          {notes.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs text-amber-700">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {events.length > 0 && (
        <section className="space-y-3">
          {events.map((ev) => {
            const formattedPrice = formatPriceRange(ev.priceRange);
            const isUnavailable = ev.priceRange.source === "unavailable" || ev.priceRange.minPrice === null;
            const badge = getPriceBadge(ev.priceRange);
            const freshness = formatRelativeTime(ev.priceRange.fetchedAt);
            const jsonOpen = Boolean(expandedJsonIds[ev.id]);

            return (
              <article
                key={ev.id}
                className={`rounded-xl border p-5 shadow-sm space-y-3 ${
                  darkMode ? "border-slate-800 bg-slate-900" : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className={`text-base font-semibold ${darkMode ? "text-white" : "text-slate-900"}`}>{ev.name}</h3>
                    <p className={`text-xs ${darkMode ? "text-slate-400" : "text-slate-600"}`}>
                      {[ev.venue, [ev.city, ev.state].filter(Boolean).join(", "), ev.date]
                        .filter(Boolean)
                        .join(" • ")}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-sm font-semibold ${
                        isUnavailable
                          ? "text-slate-500"
                          : darkMode
                            ? "text-emerald-400"
                            : "text-slate-900"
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
                  </div>
                </div>

                {ev.summary && (
                  <p className="text-xs text-slate-600 leading-relaxed">{ev.summary}</p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <span className="text-[11px] text-slate-500">{freshness}</span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleJson(ev.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      {jsonOpen ? "Hide JSON" : "View JSON"}
                    </button>
                    <a
                      href={
                        ev.ticketmasterUrl ||
                        (/ticketmaster\./i.test(ev.url)
                          ? ev.url
                          : `https://www.ticketmaster.com/search?q=${encodeURIComponent(
                              keyword.trim() ||
                                ev.name
                                  .split(/\s*[|–—:]\s*/)[0]
                                  .replace(/^(how much are|get|buy)\s+/i, "")
                                  .replace(/\s+tickets?.*$/i, "")
                                  .trim()
                            )}`)
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
                    >
                      View on Ticketmaster
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>

                {jsonOpen && (
                  <pre className="rounded-lg bg-slate-900 text-slate-100 p-3 text-xs overflow-x-auto">
                    {JSON.stringify(ev.priceRange, null, 2)}
                  </pre>
                )}
              </article>
            );
          })}
        </section>
      )}
    </main>
    </div>
  );
}

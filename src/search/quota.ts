import fs from "node:fs";
import path from "node:path";

/**
 * Per-provider usage limits, kept below the published free-tier quotas.
 *  - SerpAPI free: 250/month, 50/hour  -> default 240/month, 45/hour
 *  - LangSearch free: token-metered per day (resets 00:00 UTC), 5 req/s -> default 300 req/day, 250ms spacing
 * Override via SERPAPI_MONTHLY_LIMIT, SERPAPI_HOURLY_LIMIT, LANGSEARCH_DAILY_LIMIT.
 */
type Provider = "serpapi" | "langsearch" | "brave" | "tavily" | "seatgeek";

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

function rules(p: Provider): Array<{ window: "hour" | "day" | "month"; limit: number }> {
  if (p === "serpapi")
    return [
      { window: "month", limit: num(process.env.SERPAPI_MONTHLY_LIMIT, 240) },
      { window: "hour", limit: num(process.env.SERPAPI_HOURLY_LIMIT, 45) },
    ];
  if (p === "langsearch") return [{ window: "day", limit: num(process.env.LANGSEARCH_DAILY_LIMIT, 300) }];
  if (p === "tavily") return [{ window: "month", limit: num(process.env.TAVILY_MONTHLY_LIMIT, 900) }];
  if (p === "seatgeek") return [{ window: "day", limit: num(process.env.SEATGEEK_DAILY_LIMIT, 2000) }];
  return [{ window: "month", limit: num(process.env.BRAVE_MONTHLY_LIMIT, 900) }];
}

const MIN_GAP_MS: Record<Provider, number> = { serpapi: 0, langsearch: 250, brave: 1100, tavily: 0, seatgeek: 200 };

function bucket(window: "hour" | "day" | "month", d = new Date()): string {
  const iso = d.toISOString(); // UTC
  return window === "hour" ? iso.slice(0, 13) : window === "day" ? iso.slice(0, 10) : iso.slice(0, 7);
}

const FILE = path.join(process.cwd(), ".data", "quota.json");
let state: Record<string, number> = {};
let loaded = false;
const lastCall: Partial<Record<Provider, number>> = {};

function load() {
  if (loaded) return;
  loaded = true;
  try {
    state = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    state = {};
  }
}

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state));
  } catch {
    /* read-only FS (e.g. serverless): in-memory only */
  }
}

export interface QuotaResult {
  ok: boolean;
  reason?: string;
}

/** Reserve one call. Waits to honor per-second spacing; refuses when any window is exhausted. */
export async function consumeQuota(p: Provider): Promise<QuotaResult> {
  load();
  const rs = rules(p);
  for (const r of rs) {
    const key = `${p}:${r.window}:${bucket(r.window)}`;
    if ((state[key] || 0) >= r.limit) {
      return { ok: false, reason: `${p} ${r.window}ly quota reached (${r.limit}); skipping until it resets.` };
    }
  }
  const gap = MIN_GAP_MS[p];
  const wait = (lastCall[p] ?? 0) + gap - Date.now();
  lastCall[p] = Math.max(Date.now(), (lastCall[p] ?? 0) + gap);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));

  for (const r of rs) {
    const key = `${p}:${r.window}:${bucket(r.window)}`;
    state[key] = (state[key] || 0) + 1;
  }
  // drop stale buckets
  const live = new Set(["hour", "day", "month"].map((w) => bucket(w as "hour" | "day" | "month")));
  for (const k of Object.keys(state)) {
    if (!live.has(k.split(":").slice(2).join(":"))) delete state[k];
  }
  save();
  return { ok: true };
}

export function quotaSnapshot(): Record<string, string> {
  load();
  const out: Record<string, string> = {};
  for (const p of ["serpapi", "langsearch", "brave", "tavily", "seatgeek"] as Provider[]) {
    out[p] = rules(p)
      .map((r) => `${state[`${p}:${r.window}:${bucket(r.window)}`] || 0}/${r.limit} per ${r.window}`)
      .join(", ");
  }
  return out;
}

const cache = new Map<string, { at: number; urls: string[] }>();
const CACHE_MS = 60 * 60 * 1000;
export const queryCache = {
  get(q: string): string[] | null {
    const hit = cache.get(q);
    return hit && Date.now() - hit.at < CACHE_MS ? hit.urls : null;
  },
  set(q: string, urls: string[]) {
    if (urls.length) cache.set(q, { at: Date.now(), urls });
  },
};


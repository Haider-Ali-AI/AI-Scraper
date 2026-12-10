/**
 * Self-test scraper config. This harness is for testing bot defenses on sites
 * you own. It refuses any host that is not listed in TARGET_ALLOWLIST.
 */
export function getProxyUrl(): string | undefined {
  return process.env.PROXY_URL?.trim() || undefined;
}

export function getAllowlist(): string[] {
  return (process.env.TARGET_ALLOWLIST || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

export function assertAllowedTarget(rawUrl: string): URL {
  const url = new URL(rawUrl);
  const host = url.hostname.toLowerCase();
  const allowed = getAllowlist().some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed) {
    throw new Error(
      `Host "${host}" is not in TARGET_ALLOWLIST. Only test sites you own.`
    );
  }
  return url;
}

export const DELAY_MIN_MS = 1500;
export const DELAY_MAX_MS = 4000;
export const MAX_RETRIES = 4;
export const BACKOFF_BASE_MS = 2000;

export const CACHE_TTL_MS = 60 * 60 * 1000;

export function isObscuraEnabled(): boolean {
  return process.env.OBSCURA_ENABLED === "true";
}

export function getObscuraCdpUrl(): string {
  return process.env.OBSCURA_CDP_URL?.trim() || "http://127.0.0.1:9222";
}

export function getObscuraTimeoutMs(): number {
  const n = Number(process.env.OBSCURA_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 8000;
}

export function isTmInventoryApiEnabled(): boolean {
  return process.env.TM_INVENTORY_API_ENABLED === "true";
}


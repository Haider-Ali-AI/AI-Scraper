import { ApifyClient } from "apify-client";

export interface ApifyPriceResult {
  minPrice: number;
  maxPrice: number;
  currency: string;
}

function toValidPrice(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string") {
    const n = Number.parseFloat(v.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * Fetch live Ticketmaster event price ranges via the `tickets-dev/ticketmaster-scraper` Apify Actor.
 * Returns null if APIFY_TOKEN is not set or if the Actor run fails/returns no valid prices.
 */
export async function fetchTicketmasterPriceViaApify(
  eventUrl: string
): Promise<ApifyPriceResult | null> {
  const token = process.env.APIFY_TOKEN?.trim();
  if (!token) return null;

  const actorId =
    process.env.APIFY_TM_ACTOR_ID?.trim() || "tickets-dev/ticketmaster-scraper";

  try {
    const client = new ApifyClient({ token });
    const run = await client.actor(actorId).call(
      {
        urls: [eventUrl],
        startUrls: [{ url: eventUrl }],
      },
      { waitSecs: 60 }
    );

    if (!run?.defaultDatasetId) return null;

    const { items } = await client.dataset(run.defaultDatasetId).listItems();
    if (!Array.isArray(items) || items.length === 0) return null;

    const primaryPrices: number[] = [];
    const allPrices: number[] = [];
    let currency = "USD";

    for (const raw of items) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.currency === "string" && item.currency.trim()) {
        currency = item.currency.trim();
      }

      const candidates = [
        item.totalPrice,
        item.ticketPrice,
        item.price,
        item.minPrice,
        item.maxPrice,
      ]
        .map(toValidPrice)
        .filter((n): n is number => n !== null);

      if (candidates.length === 0) continue;

      const invType =
        typeof item.inventoryType === "string"
          ? item.inventoryType.toLowerCase()
          : "";
      if (invType.includes("primary")) {
        primaryPrices.push(...candidates);
      }
      allPrices.push(...candidates);
    }

    const pool = primaryPrices.length > 0 ? primaryPrices : allPrices;
    if (pool.length === 0) return null;

    return {
      minPrice: Math.min(...pool),
      maxPrice: Math.max(...pool),
      currency,
    };
  } catch (err) {
    console.warn(
      `[apifyTicketmaster] Failed for ${eventUrl}:`,
      err instanceof Error ? err.message : err
    );
    return null;
  }
}

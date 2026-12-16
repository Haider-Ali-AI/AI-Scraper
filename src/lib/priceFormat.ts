export interface PriceRangeLike {
  minPrice: number | null;
  maxPrice: number | null;
  currency?: string | null;
  source?: string | null;
  verified?: boolean;
  fetchedAt?: string | null;
}

export function formatPriceRange(priceRange: PriceRangeLike | null | undefined): string {
  if (!priceRange || priceRange.source === "unavailable" || priceRange.minPrice === null) {
    return "Presale prices TBA";
  }

  const currency = priceRange.currency?.trim() || "USD";
  let formatter: Intl.NumberFormat;
  try {
    formatter = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: priceRange.minPrice % 1 === 0 && (priceRange.maxPrice ?? priceRange.minPrice) % 1 === 0 ? 0 : 2,
    });
  } catch {
    formatter = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    });
  }

  const minFormatted = formatter.format(priceRange.minPrice);
  if (priceRange.maxPrice !== null && priceRange.maxPrice !== priceRange.minPrice) {
    return `${minFormatted} – ${formatter.format(priceRange.maxPrice)}`;
  }
  return `From ${minFormatted}`;
}

export interface PriceBadgeInfo {
  label: string;
  variant: "verified" | "venue";
}

export function getPriceBadge(priceRange: PriceRangeLike | null | undefined): PriceBadgeInfo | null {
  if (!priceRange || priceRange.source === "unavailable") {
    return null;
  }
  if (priceRange.source === "seatgeek_market") {
    return { label: "SeatGeek Market Price", variant: "venue" };
  }
  if (priceRange.source === "web_page_text") {
    return { label: "Web-sourced", variant: "venue" };
  }
  if (
    priceRange.verified === true ||
    priceRange.source === "ticketmaster_inventory_api" ||
    priceRange.source === "apify_ticketmaster"
  ) {
    return { label: "Verified via Ticketmaster", variant: "verified" };
  }
  if (
    priceRange.verified === false ||
    priceRange.source === "venue_json_ld" ||
    priceRange.source === "venue_text_parse" ||
    priceRange.source === "obscura_js_render"
  ) {
    return { label: "Venue Box Office", variant: "venue" };
  }
  return null;
}

export function formatRelativeTime(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return "Updated just now";
  const ts = Date.parse(isoTimestamp);
  if (Number.isNaN(ts)) return "Updated just now";

  const diffMs = Math.max(0, Date.now() - ts);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "Updated just now";
  if (diffMin < 60) return `Updated ${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Updated ${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `Updated ${diffDays}d ago`;
}

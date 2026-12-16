export type PriceSource =
  | "ticketmaster_inventory_api"
  | "apify_ticketmaster"
  | "venue_json_ld"
  | "venue_text_parse"
  | "obscura_js_render"
  | "unavailable";

export interface PriceRangeResult {
  minPrice: number | null;
  maxPrice: number | null;
  currency: string;
  source: PriceSource;
  verified: boolean;
  fetchedAt: string;
}


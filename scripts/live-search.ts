import { searchEvents } from "../src/search/eventSearch";
import { quotaSnapshot } from "../src/search/quota";

async function main() {
  const q = process.argv[2] || "americana fest";
  const out = await searchEvents(
    { keyword: q },
    {
      apiKey: process.env.TICKETMASTER_API_KEY?.trim() || undefined,
      inventoryEnabled: process.env.TM_INVENTORY_API_ENABLED === "true",
    }
  );
  console.log("notes:", out.notes);
  for (const e of out.events) {
    console.log(
      `- ${e.name} | ${e.venue} | ${e.date} | ${e.priceRange.minPrice}-${e.priceRange.maxPrice} ${e.priceRange.source} | link: ${e.url}`
    );
  }
  console.log("events:", out.events.length);
  console.log("quota:", quotaSnapshot());
}
main();

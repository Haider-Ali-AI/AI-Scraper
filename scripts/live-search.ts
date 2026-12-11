import { searchWebEvents } from "../src/search/webEventSearch";
import { quotaSnapshot } from "../src/search/quota";

async function main() {
  const q = process.argv[2] || "americana fest";
  const out = await searchWebEvents({ keyword: q });
  console.log("notes:", out.notes);
  for (const e of out.events) {
    console.log(`- ${e.name} | ${e.venue} | ${e.date} | ${e.priceRange.minPrice}-${e.priceRange.maxPrice} ${e.priceRange.source} | ${e.url}`);
  }
  console.log("events:", out.events.length);
  console.log("quota:", quotaSnapshot());
}
main();

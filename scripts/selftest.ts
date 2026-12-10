/**
 * Usage: npm run selftest -- https://healthynestpk.store/ [more urls...]
 * Requires TARGET_ALLOWLIST (e.g. healthynestpk.store) in .env.local.
 */
import { ScraperSession, scrapePage } from "../src/scraper";

async function main() {
  const urls = process.argv.slice(2);
  if (urls.length === 0) {
    console.error("Provide at least one URL on your own allowlisted site.");
    process.exit(1);
  }
  const session = new ScraperSession();
  let blocked = 0;
  for (const url of urls) {
    const { result, parsed } = await scrapePage(session, url);
    if (result.blocked) blocked++;
    console.log(
      `${result.blocked ? "BLOCKED" : "DATA   "} ${result.status} via=${result.via} ` +
        `${result.durationMs}ms ${result.url} title="${parsed.title}" ` +
        `${result.blockReason ?? ""}`
    );
  }
  console.log(`\n${urls.length - blocked}/${urls.length} requests got data through.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

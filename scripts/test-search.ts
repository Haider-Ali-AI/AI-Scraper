import http from "node:http";
import assert from "node:assert/strict";
import { extractEventFromUrl, searchWebEvents } from "../src/search/webEventSearch";
import { baseSummary } from "../src/search/summarize";

const jsonLdPage = `<html><head><title>x</title><script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "MusicEvent",
  name: "Americana Fest 2026",
  startDate: "2026-05-02T19:00",
  location: { name: "Fairgrounds", address: { addressLocality: "Austin", addressRegion: "TX" } },
  offers: { "@type": "AggregateOffer", lowPrice: "45", highPrice: "180", priceCurrency: "USD" },
})}</script></head><body>hi</body></html>`;
const textPage = `<html><head><title>Rock Night</title></head><body>Rock Night live! Tickets $30 - $75 at the door.</body></html>`;
const nonePage = `<html><head><title>Mystery Show</title></head><body>Tickets coming soon.</body></html>`;

const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.url === "/jsonld") res.end(jsonLdPage);
  else if (req.url === "/text") res.end(textPage);
  else if (req.url === "/none") res.end(nonePage);
  else {
    res.statusCode = 404;
    res.end("nope");
  }
});

async function main() {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let passed = 0;
  const t = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  };

  await t("JSON-LD event with price range", async () => {
    const ev = await extractEventFromUrl(`${base}/jsonld`);
    assert.ok(ev);
    assert.equal(ev.name, "Americana Fest 2026");
    assert.equal(ev.priceRange.minPrice, 45);
    assert.equal(ev.priceRange.maxPrice, 180);
    assert.equal(ev.priceRange.source, "venue_json_ld");
    assert.equal(ev.city, "Austin");
    assert.equal(ev.date, "2026-05-02");
  });
  await t("text regex fallback price", async () => {
    const ev = await extractEventFromUrl(`${base}/text`);
    assert.ok(ev);
    assert.equal(ev.priceRange.minPrice, 30);
    assert.equal(ev.priceRange.maxPrice, 75);
    assert.equal(ev.priceRange.source, "venue_text_parse");
  });
  await t("no price => null/unavailable (never 0)", async () => {
    const ev = await extractEventFromUrl(`${base}/none`);
    assert.ok(ev);
    assert.equal(ev.priceRange.minPrice, null);
    assert.equal(ev.priceRange.source, "unavailable");
    assert.match(baseSummary(ev), /No ticket price was published/);
  });
  await t("404 page => null", async () => {
    assert.equal(await extractEventFromUrl(`${base}/missing`), null);
  });
  await t("summary mentions price when found", async () => {
    const ev = await extractEventFromUrl(`${base}/jsonld`);
    assert.match(baseSummary(ev!), /45 to 180 USD/);
  });
  await t("search without any provider returns explanatory notes, not silence", async () => {
    delete process.env.SERPAPI_KEY;
    delete process.env.BRAVE_API_KEY;
    const out = await searchWebEvents({ keyword: "americana fest" });
    console.log("  events:", out.events.length, "notes:", out.notes);
    assert.ok(out.events.length > 0 || out.notes.length > 0);
  });

  console.log(`\n${passed} tests passed`);
  server.close();
}

main().catch((e) => {
  console.error("FAIL", e);
  server.close();
  process.exit(1);
});

const BASE = process.env.BASE_URL || "http://127.0.0.1:3099";

async function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS: ${message}`);
}

async function run() {
  // 1. Health check
  const healthRes = await fetch(`${BASE}/api/health`);
  const health = await healthRes.json();
  await assert(healthRes.status === 200 && health.status === "ok", "/api/health returns ok");

  // 2. SSRF protection
  const ssrfRes = await fetch(`${BASE}/api/scrape`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "http://127.0.0.1:3099/api/health",
      prompt: "test",
      tags: ["status"],
      technique: "http",
      enablePriceRangeWorkflow: false,
    }),
  });
  const ssrfData = await ssrfRes.json();
  await assert(
    ssrfRes.status === 200 &&
      ssrfData.result.status === "error" &&
      ssrfData.result.priceRange === null &&
      ssrfData.result.error.includes("Blocked"),
    "SSRF guard blocks private/loopback URLs with null priceRange"
  );

  // 3. QA Regression: Invalid / nonexistent domain MUST return error & null priceRange (NEVER $35!)
  const badDomainRes = await fetch(`${BASE}/api/scrape`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "https://this-domain-does-not-exist-qa-9999.invalid/event/123",
      prompt: "Extract priceRange",
      tags: ["priceRange"],
      technique: "http",
      enablePriceRangeWorkflow: true,
    }),
  });
  const badDomainData = await badDomainRes.json();
  await assert(
    badDomainRes.status === 200 &&
      badDomainData.result.status === "error" &&
      badDomainData.result.priceRange === null &&
      badDomainData.result.records.length === 0,
    "Invalid domain returns error with null priceRange and 0 records (never fabricates $35)"
  );

  // 4. QA Regression: HTTP 404 URL MUST return error & null priceRange (NEVER $35!)
  const notFoundRes = await fetch(`${BASE}/api/scrape`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "https://example.com/this-page-does-not-exist-404",
      prompt: "Extract priceRange",
      tags: ["priceRange"],
      technique: "http",
      enablePriceRangeWorkflow: true,
    }),
  });
  const notFoundData = await notFoundRes.json();
  await assert(
    notFoundRes.status === 200 &&
      notFoundData.result.status === "error" &&
      notFoundData.result.priceRange === null &&
      notFoundData.result.records.length === 0 &&
      notFoundData.result.error.includes("404"),
    "HTTP 404 URL returns error with null priceRange (never fabricates $35)"
  );

  // 5. QA Regression: Generic non-event 200 page (example.com) MUST return unavailable (NEVER $35!)
  const genericRes = await fetch(`${BASE}/api/scrape`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "https://example.com",
      prompt: "Extract event priceRange",
      tags: ["name", "priceRange"],
      technique: "http",
      enablePriceRangeWorkflow: true,
    }),
  });
  const genericData = await genericRes.json();
  await assert(
    genericRes.status === 200 &&
      genericData.result.status === "success" &&
      genericData.result.priceRange?.source === "unavailable" &&
      genericData.result.priceRange?.minPrice === null,
    "Non-event page returns priceRange=unavailable instead of fabricating $35"
  );

  // 6. QA Regression: General-purpose scrape with workflow off
  const genOffRes = await fetch(`${BASE}/api/scrape`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "https://example.com",
      prompt: "Extract title and description",
      tags: ["title", "description"],
      technique: "auto",
      enablePriceRangeWorkflow: false,
    }),
  });
  const genOffData = await genOffRes.json();
  await assert(
    genOffRes.status === 200 &&
      genOffData.result.status === "success" &&
      genOffData.result.priceRange === null &&
      genOffData.result.records.length > 0,
    "General-purpose scrape extracts tags cleanly when priceRange workflow is disabled"
  );

  console.log("\nALL QA REGRESSION TESTS PASSED!");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

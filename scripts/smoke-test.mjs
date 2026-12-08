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
      ssrfData.result.error.includes("Blocked"),
    "SSRF guard blocks private/loopback URLs"
  );

  // 3. General-purpose scrape (non-pricing tags)
  const genRes = await fetch(`${BASE}/api/scrape`, {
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
  const genData = await genRes.json();
  await assert(
    genRes.status === 200 &&
      genData.result.status === "success" &&
      genData.result.priceRange === null &&
      genData.result.records.length > 0,
    "General-purpose scrape extracts tags cleanly without forcing priceRange"
  );

  // 4. PriceRange prediction waterfall when price is missing
  const prRes = await fetch(`${BASE}/api/scrape`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "https://example.com/coldplay-los-angeles-sofi-stadium-09-15-2026/event/12345",
      prompt: "Extract event priceRange for Coldplay stadium concert in Los Angeles",
      tags: ["name", "priceRange", "minPrice", "maxPrice"],
      technique: "http",
      enablePriceRangeWorkflow: true,
    }),
  });
  const prData = await prRes.json();
  await assert(
    prRes.status === 200 &&
      prData.result.priceRange &&
      typeof prData.result.priceRange.minPrice === "number" &&
      typeof prData.result.priceRange.maxPrice === "number" &&
      prData.result.priceRange.source === "predicted-parametric",
    `PriceRange waterfall predicts transparent range (${prData.result.priceRange?.formatted}, source: ${prData.result.priceRange?.source})`
  );

  console.log("\nALL SMOKE TESTS PASSED!");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

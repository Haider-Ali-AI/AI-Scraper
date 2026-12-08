# AI Web Scraper — General Purpose & PriceRange Extractor

A simple, stateless, **24/7 Vercel-ready** general-purpose web scraper with custom AI prompts, tag extraction, multi-stack scraping techniques, and a built-in **`priceRange` retrieval & prediction workflow** (ideal for sites like Ticketmaster where free-tier APIs removed `priceRanges`).

## How It Works

1. **General-Purpose Tag & Prompt Extraction**
   - Enter any **URL**, write any **AI Prompt**, define any **Tags / Fields** to extract, and optionally scope by **HTML / CSS tags** (`main`, `table`, `.event-card`).
   - Supports **4 scraping techniques**: `Auto (All Stacks)`, `HTTP / HTML`, `Headless Browser` (JS/SPA via `puppeteer-core` + `@sparticuz/chromium`), and `JSON API`.
   - **Low-Token AI Extraction (Groq Ready)**: Optimized compact page context (~1,200–1,600 input tokens max, `max_tokens: 900`) defaulting to Groq's **`llama-3.1-8b-instant`** (highest free-tier quota: 500k tokens/day, ~560 tok/s, native JSON mode).
   - Download outputs as **CSV**, **JSON**, or **Markdown**.

2. **4-Stage `priceRange` Retrieval & Prediction Waterfall**
   1. **Direct Structured Data (`direct-jsonld` / `direct-api`)** — Schema.org `AggregateOffer` (`lowPrice` / `highPrice`), embedded hydration JSON, and API `priceRanges`.
   2. **Direct Page DOM / AI Extraction (`direct-page`)** — Visible prices and ranges from the page.
   3. **Cross-Market Live Lookup (`cross-market:seatgeek`)** — When `SEATGEEK_CLIENT_ID` is set (plus optional `TICKETMASTER_API_KEY`), queries SeatGeek Events API v2 (`lowest_price` / `highest_price`).
   4. **Parameter-Based Prediction (`predicted-ai` / `predicted-parametric`)** — Uses category/genre, venue tier, city market tier, and lead time to estimate a transparent `priceRange`.

## Run Locally

```powershell
cd supply-chain-scraper
npm.cmd install
npm.cmd run dev
```

Open `http://localhost:3001`. *(Runs on port `3001` by default to avoid conflicts with services on port `3000`, and redirects local dev cache outside OneDrive to prevent Windows `EBUSY` locks.)*

## Deploy 24/7 to Vercel

1. Push `supply-chain-scraper/` to GitHub and import it at [vercel.com/new](https://vercel.com/new) (or run `npx.cmd vercel --prod`).
2. In **Vercel → Project Settings → Environment Variables**, add `GROQ_API_KEY` (and optionally `GROQ_MODEL=llama-3.1-8b-instant`, `SEATGEEK_CLIENT_ID`, `TICKETMASTER_API_KEY`).

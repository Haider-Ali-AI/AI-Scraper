import { NextResponse } from "next/server";
import { resolveActiveAIProvider } from "@/lib/extractor/aiExtractor";
import { isBrowserEngineAvailable } from "@/lib/scraper/browserFetcher";

export const runtime = "nodejs";

export async function GET() {
  try {
    const ai = resolveActiveAIProvider();
    const browser = await isBrowserEngineAvailable();

    return NextResponse.json({
      status: "ok",
      aiProvider: ai.provider,
      aiModel: ai.model || null,
      browserEngine: browser.mode,
      ticketmasterApiConfigured: Boolean(process.env.TICKETMASTER_API_KEY),
      tmInventoryApiEnabled: process.env.TM_INVENTORY_API_ENABLED === "true",
      seatgeekConfigured: Boolean(process.env.SEATGEEK_CLIENT_ID),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Health check failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

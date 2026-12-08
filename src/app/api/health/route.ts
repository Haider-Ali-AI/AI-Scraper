import { NextResponse } from "next/server";
import { resolveActiveAIProvider } from "@/lib/extractor/aiExtractor";
import { isBrowserEngineAvailable } from "@/lib/scraper/browserFetcher";

export const runtime = "nodejs";

export async function GET() {
  const ai = resolveActiveAIProvider();
  const browser = await isBrowserEngineAvailable();

  return NextResponse.json({
    status: "ok",
    aiProvider: ai.provider,
    aiModel: ai.model || null,
    browserEngine: browser.mode,
    ticketmasterApiConfigured: Boolean(process.env.TICKETMASTER_API_KEY),
    seatgeekConfigured: Boolean(process.env.SEATGEEK_CLIENT_ID),
  });
}

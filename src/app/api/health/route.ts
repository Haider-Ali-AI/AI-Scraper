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
    browserEngine: browser.mode,
  });
}

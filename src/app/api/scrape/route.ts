import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { runScrape } from "@/lib/pipeline";

export const runtime = "nodejs";
export const maxDuration = 60;

const scrapeSchema = z.object({
  url: z.string().min(1, "URL is required"),
  prompt: z.string().max(3000).default("Extract requested fields from this page"),
  tags: z.array(z.string().min(1).max(60)).default([]),
  htmlTagSelector: z.string().max(300).optional(),
  technique: z.enum(["auto", "http", "browser", "api"]).default("auto"),
  enablePriceRangeWorkflow: z.boolean().optional().default(true),
  aiConfig: z
    .object({
      provider: z
        .enum(["auto", "groq", "openai", "gemini", "anthropic", "heuristic"])
        .optional(),
      apiKey: z.string().max(300).optional(),
      model: z.string().max(120).optional(),
      baseUrl: z.string().max(300).optional(),
    })
    .optional(),
  integrations: z
    .object({
      seatgeekClientId: z.string().max(200).optional(),
      ticketmasterApiKey: z.string().max(200).optional(),
    })
    .optional(),
});

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = scrapeSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const result = await runScrape(parsed.data);
    return NextResponse.json({ result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Scrape failed" },
      { status: 500 }
    );
  }
}

import { NextRequest, NextResponse } from "next/server";
import { lookupEvent, searchEvents } from "@/search/eventSearch";
import { summarizeEvents } from "@/search/summarize";

export const runtime = "nodejs";

export interface PresaleEventItem {
  id: string;
  name: string;
  url: string;
  ticketmasterUrl?: string;
  date: string | null;
  venue: string | null;
  summary?: string;
  city: string | null;
  state: string | null;
  priceRange: {
    minPrice: number | null;
    maxPrice: number | null;
    currency: string;
    source: string;
    verified: boolean;
    fetchedAt: string;
  };
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const apiKey =
      req.headers.get("x-ticketmaster-key")?.trim() ||
      process.env.TICKETMASTER_API_KEY?.trim() ||
      undefined;
    const inventoryEnabled =
      req.headers.get("x-tm-inventory-enabled") === "true" ||
      process.env.TM_INVENTORY_API_ENABLED === "true";

    const rawEventId = searchParams.get("eventId")?.trim();
    const rawUrl = searchParams.get("url")?.trim();

    if (rawEventId || rawUrl) {
      const events = await lookupEvent(
        { eventId: rawEventId, url: rawUrl },
        { apiKey, inventoryEnabled }
      );
      return NextResponse.json({
        events: await summarizeEvents(events),
        notes: events.length ? [] : ["Could not read an event from that URL (page unreachable, blocked, or no event data)."],
        cachedTtlSeconds: 3600,
      });
    }

    const keyword = searchParams.get("keyword")?.trim() || "";
    const stateCode = searchParams.get("stateCode")?.trim() || "";
    const city = searchParams.get("city")?.trim() || "";
    const category = searchParams.get("classificationName")?.trim() || "";

    const outcome = await searchEvents(
      { keyword, stateCode, city, category },
      { apiKey, inventoryEnabled }
    );

    return NextResponse.json({
      events: await summarizeEvents(outcome.events),
      notes: outcome.notes,
      cachedTtlSeconds: 3600,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

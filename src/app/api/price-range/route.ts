import { NextRequest, NextResponse } from "next/server";
import { resolveEventPriceRange } from "@/pricing/resolver";
import { parseTicketmasterWebUrl } from "@/lib/scraper/ticketmasterApiAdapter";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const rawUrl = searchParams.get("url")?.trim() || "";
    const rawEventId = searchParams.get("eventId")?.trim() || "";

    if (!rawUrl && !rawEventId) {
      return NextResponse.json(
        { error: "Provide either a ?url=<event_url> or ?eventId=<id> query parameter." },
        { status: 400 }
      );
    }

    let eventId = rawEventId;
    let eventUrl = rawUrl;

    if (!eventId && eventUrl) {
      try {
        eventId = parseTicketmasterWebUrl(eventUrl).eventId || "";
      } catch {
        eventId = "";
      }
      if (!eventId) {
        const match = eventUrl.match(/\/event\/([A-Za-z0-9]+)/i);
        if (match) eventId = match[1];
      }
    }

    if (!eventUrl && eventId) {
      eventUrl = `https://www.ticketmaster.com/event/${encodeURIComponent(eventId)}`;
    }

    const result = await resolveEventPriceRange(
      eventId || Buffer.from(eventUrl).toString("base64url").slice(0, 16),
      eventUrl || null
    );

    return NextResponse.json({
      eventId: eventId || null,
      ...result,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

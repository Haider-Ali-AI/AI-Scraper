import type { PresaleEventItem } from "@/app/api/prices/route";

/** Deterministic description, always available (also the fallback when no LLM key). */
export function baseSummary(ev: PresaleEventItem): string {
  const where = [ev.venue, [ev.city, ev.state].filter(Boolean).join(", ")].filter(Boolean).join(" in ");
  const when = ev.date ? ` on ${ev.date}` : "";
  const p = ev.priceRange;
  let price: string;
  if (p.minPrice === null) {
    price = "No ticket price was published on the source page, so pricing is not available yet (it may be presale-only or sold through the venue box office).";
  } else if (p.maxPrice !== null && p.maxPrice !== p.minPrice) {
    price = `Published prices range from ${p.minPrice} to ${p.maxPrice} ${p.currency}.`;
  } else {
    price = `Tickets start from ${p.minPrice} ${p.currency}.`;
  }
  return `${ev.name}${where ? ` at ${where}` : ""}${when}. ${price}`;
}

/** Optional LLM polish via Groq (OpenAI-compatible). Never throws; falls back to baseSummary. */
export async function summarizeEvents(events: PresaleEventItem[]): Promise<PresaleEventItem[]> {
  const withBase = events.map((e) => ({ ...e, summary: baseSummary(e) }));
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key || events.length === 0) return withBase;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const facts = events.map((e, i) => ({
      i,
      name: e.name,
      venue: e.venue,
      city: e.city,
      state: e.state,
      date: e.date,
      minPrice: e.priceRange.minPrice,
      maxPrice: e.priceRange.maxPrice,
      currency: e.priceRange.currency,
      priceSource: e.priceRange.source,
    }));
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || "openai/gpt-oss-20b",
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              'Write one concise (max 2 sentences) factual summary per event using ONLY the given fields. Always state the ticket price if minPrice is non-null; if null say explicitly that no price was found. Never invent facts. Reply as JSON: {"summaries":["...", ...]} in the same order.',
          },
          { role: "user", content: JSON.stringify(facts) },
        ],
      }),
    });
    if (!res.ok) return withBase;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const parsed = JSON.parse(data.choices?.[0]?.message?.content || "{}") as { summaries?: unknown };
    const list = Array.isArray(parsed.summaries) ? parsed.summaries : [];
    return withBase.map((e, i) =>
      typeof list[i] === "string" && list[i] ? { ...e, summary: list[i] as string } : e
    );
  } catch {
    return withBase;
  } finally {
    clearTimeout(timer);
  }
}

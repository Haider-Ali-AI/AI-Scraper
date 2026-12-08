import {
  AIProviderType,
  ExtractedRecord,
  FetchedPage,
  TokenUsage,
} from "../types";
import { extractHeuristically } from "./heuristicExtractor";

export interface ExtractionOptions {
  page: FetchedPage;
  prompt: string;
  tags: string[];
  aiConfig?: {
    provider?: AIProviderType;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  };
}

export interface ExtractionResult {
  records: ExtractedRecord[];
  summary: string;
  engineLabel: string;
  tokenUsage?: TokenUsage | null;
}

export interface ResolvedProvider {
  provider: "groq" | "openai" | "gemini" | "anthropic" | "heuristic";
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";

export function resolveActiveAIProvider(aiConfig?: {
  provider?: AIProviderType;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}): ResolvedProvider {
  const requested =
    aiConfig?.provider || (process.env.AI_PROVIDER as AIProviderType) || "auto";

  if (requested === "heuristic") {
    return { provider: "heuristic" };
  }

  const groqKey =
    (requested === "groq" ? aiConfig?.apiKey : undefined) ||
    (requested === "auto" && aiConfig?.apiKey?.startsWith("gsk_")
      ? aiConfig.apiKey
      : undefined) ||
    process.env.GROQ_API_KEY;

  const openaiKey =
    (requested === "openai" ? aiConfig?.apiKey : undefined) ||
    (requested === "auto" &&
    aiConfig?.apiKey?.startsWith("sk-") &&
    !aiConfig.apiKey.startsWith("sk-ant-")
      ? aiConfig.apiKey
      : undefined) ||
    process.env.OPENAI_API_KEY;

  const geminiKey =
    (requested === "gemini" ? aiConfig?.apiKey : undefined) ||
    (requested === "auto" && aiConfig?.apiKey?.startsWith("AIza")
      ? aiConfig.apiKey
      : undefined) ||
    process.env.GEMINI_API_KEY;

  const anthropicKey =
    (requested === "anthropic" ? aiConfig?.apiKey : undefined) ||
    (requested === "auto" && aiConfig?.apiKey?.startsWith("sk-ant-")
      ? aiConfig.apiKey
      : undefined) ||
    process.env.ANTHROPIC_API_KEY;

  if (requested === "groq" && groqKey) {
    return {
      provider: "groq",
      apiKey: groqKey,
      model: aiConfig?.model || process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL,
      baseUrl: GROQ_BASE_URL,
    };
  }

  if (requested === "openai" && openaiKey) {
    return {
      provider: "openai",
      apiKey: openaiKey,
      model: aiConfig?.model || process.env.OPENAI_MODEL || "gpt-4o-mini",
      baseUrl:
        aiConfig?.baseUrl ||
        process.env.OPENAI_BASE_URL ||
        "https://api.openai.com/v1",
    };
  }

  if (requested === "gemini" && geminiKey) {
    return {
      provider: "gemini",
      apiKey: geminiKey,
      model: aiConfig?.model || process.env.GEMINI_MODEL || "gemini-2.5-flash",
    };
  }

  if (requested === "anthropic" && anthropicKey) {
    return {
      provider: "anthropic",
      apiKey: anthropicKey,
      model:
        aiConfig?.model ||
        process.env.ANTHROPIC_MODEL ||
        "claude-3-5-haiku-latest",
    };
  }

  if (requested === "auto") {
    if (groqKey) {
      return {
        provider: "groq",
        apiKey: groqKey,
        model: aiConfig?.model || process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL,
        baseUrl: GROQ_BASE_URL,
      };
    }
    if (geminiKey) {
      return {
        provider: "gemini",
        apiKey: geminiKey,
        model: aiConfig?.model || process.env.GEMINI_MODEL || "gemini-2.5-flash",
      };
    }
    if (openaiKey) {
      return {
        provider: "openai",
        apiKey: openaiKey,
        model: aiConfig?.model || process.env.OPENAI_MODEL || "gpt-4o-mini",
        baseUrl:
          aiConfig?.baseUrl ||
          process.env.OPENAI_BASE_URL ||
          "https://api.openai.com/v1",
      };
    }
    if (anthropicKey) {
      return {
        provider: "anthropic",
        apiKey: anthropicKey,
        model:
          aiConfig?.model ||
          process.env.ANTHROPIC_MODEL ||
          "claude-3-5-haiku-latest",
      };
    }
  }

  return { provider: "heuristic" };
}

/**
 * Low-token context builder (~1,200-1,600 tokens max) optimized for Groq free-tier TPM/TPD limits.
 */
function buildCompactPageContext(page: FetchedPage): string {
  const MAX_TOTAL_CHARS = 5800;
  const parts: string[] = [`URL:${page.finalUrl}`, `TITLE:${page.title}`];
  let used = parts.join("\n").length;

  if (page.structuredData.length > 0 && used < MAX_TOTAL_CHARS) {
    const jsonChunk = JSON.stringify(page.structuredData).slice(0, 1800);
    parts.push(`JSON:${jsonChunk}`);
    used += jsonChunk.length + 6;
  }

  if (page.tables.length > 0 && used < MAX_TOTAL_CHARS) {
    const budget = Math.min(2200, MAX_TOTAL_CHARS - used);
    const tablesText = page.tables
      .slice(0, 3)
      .map(
        (t) =>
          `${t.headers.join("|")}\n${t.rows
            .slice(0, 20)
            .map((r) => r.join("|"))
            .join("\n")}`
      )
      .join("\n--\n")
      .slice(0, budget);
    parts.push(`TABLES:\n${tablesText}`);
    used += tablesText.length + 8;
  }

  const remaining = MAX_TOTAL_CHARS - used;
  if (remaining > 200) {
    const compactText = page.textContent
      .replace(/[ \t]+/g, " ")
      .replace(/\n{2,}/g, "\n")
      .trim()
      .slice(0, remaining);
    parts.push(`TEXT:\n${compactText}`);
  }

  return parts.join("\n");
}

function buildCompactSystemPrompt(tags: string[]): string {
  const fieldsLine =
    tags.length > 0 ? tags.join(", ") : "infer concise fields from prompt";
  return `Extract factual data from the page. Never invent values.
Return ONLY JSON: {"summary":"1 short sentence","records":[{...}]}
Target fields: ${fieldsLine}.
Split price ranges into numeric minPrice, maxPrice, currency when possible.`;
}

function parseJsonResponse(rawText: string): {
  summary: string;
  records: ExtractedRecord[];
} {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  const jsonSlice =
    firstBrace !== -1 && lastBrace > firstBrace
      ? cleaned.slice(firstBrace, lastBrace + 1)
      : cleaned;

  const parsed = JSON.parse(jsonSlice) as {
    summary?: unknown;
    records?: unknown;
  };

  const rawRecords = Array.isArray(parsed.records) ? parsed.records : [];
  const normalizedRecords: ExtractedRecord[] = rawRecords
    .filter((r): r is Record<string, unknown> =>
      Boolean(r && typeof r === "object")
    )
    .map((row) => {
      const clean: ExtractedRecord = {};
      for (const [k, v] of Object.entries(row)) {
        if (
          typeof v === "string" ||
          typeof v === "number" ||
          typeof v === "boolean" ||
          v === null
        ) {
          clean[k] = v;
        } else if (v !== undefined) {
          clean[k] = JSON.stringify(v);
        }
      }
      return clean;
    });

  return {
    summary:
      typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : `Extracted ${normalizedRecords.length} records.`,
    records: normalizedRecords,
  };
}

async function callOpenAICompatible(
  provider: ResolvedProvider,
  systemPrompt: string,
  userPrompt: string
): Promise<{ text: string; usage: TokenUsage | null }> {
  const endpoint = `${(
    provider.baseUrl || "https://api.openai.com/v1"
  ).replace(/\/$/, "")}/chat/completions`;
  const modelName = provider.model || DEFAULT_GROQ_MODEL;
  const payload: Record<string, unknown> = {
    model: modelName,
    temperature: 0.1,
    max_tokens: 900,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  };
  if (provider.provider === "groq" && modelName.includes("gpt-oss")) {
    payload.reasoning_effort = "low";
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      `${provider.provider} error (${res.status}): ${(await res.text()).slice(0, 180)}`
    );
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };
  return {
    text: data.choices?.[0]?.message?.content || "",
    usage: data.usage
      ? {
          promptTokens: data.usage.prompt_tokens ?? 0,
          completionTokens: data.usage.completion_tokens ?? 0,
          totalTokens: data.usage.total_tokens ?? 0,
        }
      : null,
  };
}

async function callGemini(
  provider: ResolvedProvider,
  systemPrompt: string,
  userPrompt: string
): Promise<{ text: string; usage: TokenUsage | null }> {
  const model = provider.model || "gemini-2.5-flash";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(provider.apiKey || "")}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 900,
        responseMimeType: "application/json",
      },
    }),
  });
  if (!res.ok) {
    throw new Error(`Gemini error (${res.status}): ${(await res.text()).slice(0, 180)}`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };
  return {
    text: data.candidates?.[0]?.content?.parts?.[0]?.text || "",
    usage: data.usageMetadata
      ? {
          promptTokens: data.usageMetadata.promptTokenCount ?? 0,
          completionTokens: data.usageMetadata.candidatesTokenCount ?? 0,
          totalTokens: data.usageMetadata.totalTokenCount ?? 0,
        }
      : null,
  };
}

async function callAnthropic(
  provider: ResolvedProvider,
  systemPrompt: string,
  userPrompt: string
): Promise<{ text: string; usage: TokenUsage | null }> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": provider.apiKey || "",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: provider.model || "claude-3-5-haiku-latest",
      max_tokens: 900,
      temperature: 0.1,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });
  if (!res.ok) {
    throw new Error(
      `Anthropic error (${res.status}): ${(await res.text()).slice(0, 180)}`
    );
  }
  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const promptTokens = data.usage?.input_tokens ?? 0;
  const completionTokens = data.usage?.output_tokens ?? 0;
  return {
    text: data.content?.find((c) => c.type === "text")?.text || "",
    usage: data.usage
      ? {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
        }
      : null,
  };
}

export async function extractStructuredData(
  options: ExtractionOptions
): Promise<ExtractionResult> {
  const active = resolveActiveAIProvider(options.aiConfig);

  if (active.provider === "heuristic") {
    const fallback = extractHeuristically(options.page);
    return {
      records: fallback.records,
      summary: fallback.summary,
      engineLabel: "heuristic",
      tokenUsage: null,
    };
  }

  const systemPrompt = buildCompactSystemPrompt(options.tags);
  const userPrompt = `TASK: ${options.prompt}\n${buildCompactPageContext(
    options.page
  )}`;

  try {
    let res: { text: string; usage: TokenUsage | null } = {
      text: "",
      usage: null,
    };
    if (active.provider === "groq" || active.provider === "openai") {
      res = await callOpenAICompatible(active, systemPrompt, userPrompt);
    } else if (active.provider === "gemini") {
      res = await callGemini(active, systemPrompt, userPrompt);
    } else if (active.provider === "anthropic") {
      res = await callAnthropic(active, systemPrompt, userPrompt);
    }
    const parsed = parseJsonResponse(res.text);
    return {
      records: parsed.records,
      summary: parsed.summary,
      engineLabel: `${active.provider} (${active.model})`,
      tokenUsage: res.usage,
    };
  } catch (error) {
    const fallback = extractHeuristically(options.page);
    const reason = error instanceof Error ? error.message : "AI request failed";
    return {
      records: fallback.records,
      summary: `AI fallback (${reason}). ${fallback.summary}`,
      engineLabel: "heuristic-fallback",
      tokenUsage: null,
    };
  }
}

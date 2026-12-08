export type ScrapeStrategy = "auto" | "http" | "browser" | "api";

export type AIProviderType =
  | "auto"
  | "groq"
  | "openai"
  | "gemini"
  | "anthropic"
  | "heuristic";

export interface ExtractedTable {
  headers: string[];
  rows: string[][];
}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  engineUsed: "api" | "http" | "browser";
  escalatedToBrowser: boolean;
  escalationReason?: string;
  detectedStack: string[];
  title: string;
  description: string;
  textContent: string;
  tables: ExtractedTable[];
  structuredData: unknown[];
  rawJson?: unknown;
  linksCount: number;
  fetchDurationMs: number;
  blocked?: boolean;
  blockReason?: string;
}

export type ExtractedRecord = Record<string, string | number | boolean | null>;

export type PriceRangeSource =
  | "direct-jsonld"
  | "direct-api"
  | "direct-page"
  | "cross-market:seatgeek"
  | "predicted-ai"
  | "predicted-parametric"
  | "unavailable";

export interface PriceRangeResolution {
  minPrice: number | null;
  maxPrice: number | null;
  currency: string;
  formatted: string;
  source: PriceRangeSource;
  confidence: "verified" | "high" | "medium" | "low";
  notes: string;
  parametersUsed: Record<string, string | number | null>;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ScrapeInput {
  url: string;
  prompt: string;
  tags: string[];
  htmlTagSelector?: string;
  technique: ScrapeStrategy;
  enablePriceRangeWorkflow?: boolean;
  aiConfig?: {
    provider?: AIProviderType;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  };
  integrations?: {
    seatgeekClientId?: string;
    ticketmasterApiKey?: string;
  };
}

export interface ScrapeResult {
  url: string;
  finalUrl: string;
  status: "success" | "blocked" | "error";
  error?: string;
  techniqueUsed?: "api" | "http" | "browser";
  escalatedToBrowser?: boolean;
  detectedStack: string[];
  extractionEngine: string;
  tokenUsage?: TokenUsage | null;
  title?: string;
  summary: string;
  records: ExtractedRecord[];
  priceRange?: PriceRangeResolution | null;
  durationMs: number;
  scrapedAt: string;
}

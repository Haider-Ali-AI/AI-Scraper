export interface ScrapeResult {
  url: string;
  status: number;
  via: "http" | "browser";
  contentType: string;
  body: string;
  blocked: boolean;
  blockReason?: string;
  durationMs: number;
}

export interface ParsedPage {
  title: string;
  json?: unknown;
  links: string[];
  textSnippet: string;
  jsRequired: boolean;
}

export interface SerializedCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number; // unix seconds, -1 for session
  httpOnly: boolean;
  secure: boolean;
}

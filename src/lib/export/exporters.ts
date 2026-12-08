import { ExtractedRecord, ScrapeResult } from "../types";

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function recordsToCsv(records: ExtractedRecord[]): string {
  if (records.length === 0) return "";
  const headers = Array.from(
    records.reduce((set, row) => {
      Object.keys(row).forEach((k) => set.add(k));
      return set;
    }, new Set<string>())
  );

  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...records.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(",")),
  ];
  return `\uFEFF${lines.join("\r\n")}`;
}

export function resultToMarkdown(result: ScrapeResult): string {
  const lines: string[] = [
    `# Scrape Result`,
    `- **URL:** ${result.finalUrl}`,
    `- **Scraped At (UTC):** ${result.scrapedAt}`,
    `- **Technique:** ${result.techniqueUsed || "n/a"} | **Extractor:** ${result.extractionEngine}`,
    `- **Summary:** ${result.summary}`,
  ];

  if (result.priceRange) {
    lines.push(
      `- **Price Range:** ${result.priceRange.formatted} (source: \`${result.priceRange.source}\`, confidence: ${result.priceRange.confidence})`
    );
  }
  lines.push("");

  if (result.records.length === 0) {
    lines.push("_No records extracted._");
    return lines.join("\n");
  }

  const headers = Array.from(
    result.records.reduce((set, row) => {
      Object.keys(row).forEach((k) => set.add(k));
      return set;
    }, new Set<string>())
  );

  lines.push(`| ${headers.join(" | ")} |`);
  lines.push(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const row of result.records) {
    lines.push(
      `| ${headers
        .map((h) => String(row[h] ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "))
        .join(" | ")} |`
    );
  }
  return lines.join("\n");
}

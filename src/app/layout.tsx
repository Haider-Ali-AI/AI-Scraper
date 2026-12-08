import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AI Web Scraper — General Purpose & PriceRange Extractor",
  description:
    "Simple general-purpose AI web scraper with custom prompts, tags, multi-stack scraping techniques, priceRange retrieval & prediction, and CSV/JSON/Markdown downloads.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}

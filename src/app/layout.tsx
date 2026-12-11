import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://presale-price-ep.vercel.app"),
  title: "Presale Price Explorer — US Ticket Price Ranges & API Console",
  description:
    "Live US presale & primary ticket price ranges across venues, powered by Ticketmaster API, open-web discovery, and official venue box office feeds.",
  icons: {
    icon: [
      {
        url: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='%230f172a'/><text x='16' y='22' font-size='18' font-family='system-ui,sans-serif' font-weight='700' text-anchor='middle' fill='%2310b981'>$</text></svg>",
        type: "image/svg+xml",
      },
    ],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}

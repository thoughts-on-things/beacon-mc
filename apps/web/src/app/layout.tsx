import type { Metadata } from "next";
import type { ReactNode } from "react";
import {
  Figtree,
  Space_Mono,
  Bricolage_Grotesque,
  Silkscreen,
} from "next/font/google";
import "./globals.css";
import { DebugMenu } from "@/debug/debug-menu";

// Body & UI text.
const sans = Figtree({
  subsets: ["latin"],
  variable: "--font-sans-loaded",
  display: "swap",
});

// Data, telemetry, code, stat readouts.
const mono = Space_Mono({
  subsets: ["latin"],
  variable: "--font-mono-loaded",
  display: "swap",
  weight: ["400", "700"],
});

// Display grotesque for headings, titles, and prominent numerals. Wired into
// the `--font-display` theme token. Not for body copy.
const display = Bricolage_Grotesque({
  subsets: ["latin"],
  variable: "--font-display-loaded",
  display: "swap",
  weight: ["400", "500", "600", "700", "800"],
});

// The pixel nod (Silkscreen) for tiny uppercase labels — eyebrows, section
// labels, live/status captions. Wired into `--font-pixel`. Never body copy.
const pixel = Silkscreen({
  subsets: ["latin"],
  variable: "--font-pixel-loaded",
  display: "swap",
  weight: ["400", "700"],
});

// `metadataBase` is required for Next.js to resolve relative og:image URLs to
// absolute URLs. Crawlers (iMessage, Discord, Slack) reject relative paths.
export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.PUBLIC_APP_URL ?? "http://localhost:3000",
  ),
  title: "Beacon",
  description: "Minecraft servers, run by real people.",
  openGraph: {
    title: "Beacon",
    description: "Minecraft servers, run by real people.",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Beacon",
    description: "Minecraft servers, run by real people.",
  },
};

// This is a per-user authenticated app: nothing should be statically
// generated. Forces all pages to render at request time.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${sans.variable} ${mono.variable} ${display.variable} ${pixel.variable}`}
      style={{
        fontFamily:
          "var(--font-sans-loaded), var(--font-sans, ui-sans-serif, system-ui)",
      }}
    >
      <body>
        {children}
        <DebugMenu />
      </body>
    </html>
  );
}

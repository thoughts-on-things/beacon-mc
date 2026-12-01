// Biome info for the map overlay's hover card. Name + canonical wiki link are
// derived from the id; the description is pulled from the Minecraft Wiki's
// MediaWiki API and cached (the page text rarely changes), so the hover path
// is fast and resilient — a wiki hiccup just drops the blurb, never the card.
//
// Session-gated like the rest of the map surface. The `id` segment is a biome
// local id ("plains", "old_growth_pine_taiga"); the client strips the
// namespace before calling so there is no colon to url-encode.

import { NextResponse } from "next/server";

import { getSessionLite } from "@/lib/session";
import { biomeDisplayName, biomeWikiUrl } from "@beacon/shared/biome-style";

export const dynamic = "force-dynamic";

const WIKI_API = "https://minecraft.wiki/api.php";
const MAX_DESCRIPTION = 600;

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const lite = await getSessionLite();
  if (!lite) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { id: raw } = await ctx.params;
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // Malformed escape: fall back to the raw segment.
  }

  const name = biomeDisplayName(id);
  const url = biomeWikiUrl(id);
  const description = await fetchWikiExtract(name).catch(() => null);

  return NextResponse.json(
    { id, name, url, description },
    { headers: { "cache-control": "private, max-age=86400" } },
  );
}

async function fetchWikiExtract(title: string): Promise<string | null> {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    redirects: "1",
    titles: title,
  });
  const res = await fetch(`${WIKI_API}?${params.toString()}`, {
    headers: { "user-agent": "beacon-map/1.0 (biome overlay)" },
    signal: AbortSignal.timeout(5000),
    next: { revalidate: 604800 }, // 7d: shared across users, page text is stable
  });
  if (!res.ok) return null;

  const data: unknown = await res.json();
  const extract = firstExtract(data);
  return extract ? truncate(extract.trim(), MAX_DESCRIPTION) : null;
}

function firstExtract(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const pages = (data as { query?: { pages?: Record<string, unknown> } }).query?.pages;
  if (!pages) return null;
  for (const page of Object.values(pages)) {
    const extract = (page as { extract?: unknown }).extract;
    if (typeof extract === "string" && extract.trim()) return extract;
  }
  return null;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastStop = cut.lastIndexOf(". ");
  if (lastStop > max * 0.5) return cut.slice(0, lastStop + 1);
  return `${cut.trimEnd()}…`;
}

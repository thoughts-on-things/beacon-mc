import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import { getModProviderInfo } from "@beacon/shared/mod-provider";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";
import {
  parseModFacetList,
  parseModProviderId,
  parseModSearchLimit,
  parseModSearchQuery,
} from "@/lib/mod-search-inputs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Admin-only search proxy. Browser POST→RPC isn't enough here because
// admin-rpc calls require server-side auth + caller resolution; this
// route owns both. Search hits are admin-only just like every other
// mods.* verb.
export async function GET(req: NextRequest): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new NextResponse("forbidden", { status: 403 });
  }
  const url = new URL(req.url);
  const q = parseModSearchQuery(url.searchParams.get("q"));
  if (q === null) return new NextResponse("query too long", { status: 400 });
  const provider = parseModProviderId(url.searchParams.get("provider"));
  if (provider === null) {
    return new NextResponse("unknown provider", { status: 400 });
  }
  // Only a local catalog (the custom library) lists without a query.
  if (!q && !(provider && getModProviderInfo(provider).listsWithoutQuery)) {
    return NextResponse.json({ hits: [], total: 0 });
  }
  const limit = parseModSearchLimit(url.searchParams.get("limit"));
  // Three modes, controlled by query params:
  //   - default: omit overrides → verb falls back to live loader/MC
  //   - `loaders=fabric&gameVersions=1.21.4`: explicit override
  //   - `unfiltered=1`: pass empty arrays → verb drops the filter
  //     entirely so an operator can browse the provider wholesale
  const unfiltered = url.searchParams.get("unfiltered") === "1";
  const loaders = unfiltered
    ? []
    : parseModFacetList(url.searchParams.get("loaders"));
  const gameVersions = unfiltered
    ? []
    : parseModFacetList(url.searchParams.get("gameVersions"));
  const sort = parseSort(url.searchParams.get("sort"));
  const categories = parseModFacetList(url.searchParams.get("categories"));
  try {
    const result = await rpc.call(
      "mods.search",
      {
        ...(provider ? { provider } : {}),
        query: q,
        limit,
        ...(unfiltered || loaders.length > 0 ? { loaders } : {}),
        ...(unfiltered || gameVersions.length > 0 ? { gameVersions } : {}),
        ...(sort ? { sort } : {}),
        ...(categories.length > 0 ? { categories } : {}),
        // "Show all" also lifts the server_side facet, so a client-only mod
        // can be staged onto the server if the operator insists.
        ...(unfiltered ? { includeAllSides: true } : {}),
      },
      { userId: me.session.user.id, requestId: randomUUID() },
    );
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: message.slice(0, 200) },
      { status: 502 },
    );
  }
}

const SORTS = ["relevance", "downloads", "follows", "newest", "updated"] as const;
type Sort = (typeof SORTS)[number];

// Validates the sort param against the verb's enum so an arbitrary
// query value can't reach the provider's sort param.
function parseSort(raw: string | null): Sort | null {
  return raw && (SORTS as readonly string[]).includes(raw)
    ? (raw as Sort)
    : null;
}

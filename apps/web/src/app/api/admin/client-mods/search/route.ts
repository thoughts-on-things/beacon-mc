import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";
import { isClientPackLoader } from "@beacon/shared/client-pack";
import {
  parseModFacetList,
  parseModMcVersion,
  parsePlayerModProviderId,
  parseModSearchLimit,
  parseModSearchQuery,
} from "@/lib/mod-search-inputs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Admin-only client-mod search proxy. Owns server-side auth + caller
// resolution so a client component can search a mod provider without
// exposing the RPC token. Mirrors /api/admin/mods/search for server
// plugins.
export async function GET(req: NextRequest): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new NextResponse("forbidden", { status: 403 });
  }
  const url = new URL(req.url);
  const q = parseModSearchQuery(url.searchParams.get("q"));
  if (q === null) return new NextResponse("query too long", { status: 400 });
  if (!q) return NextResponse.json({ hits: [], total: 0 });
  const provider = parsePlayerModProviderId(url.searchParams.get("provider"));
  if (provider === null) {
    return new NextResponse("unknown provider", { status: 400 });
  }
  const limit = parseModSearchLimit(url.searchParams.get("limit"));
  // "Show all" drops the loader/MC and client_side facets so the operator can
  // stage anything — including a server-classified library the client loader
  // still needs (e.g. Lithostitched), which the default filter hides.
  const unfiltered = url.searchParams.get("unfiltered") === "1";
  const loaderParam = url.searchParams.get("loader") ?? "";
  const loader =
    !unfiltered && isClientPackLoader(loaderParam) ? loaderParam : undefined;
  const mcVersion = parseModMcVersion(url.searchParams.get("mcVersion"));
  if (mcVersion === null) {
    return new NextResponse("Minecraft version too long", { status: 400 });
  }
  const sort = parseSort(url.searchParams.get("sort"));
  const categories = parseModFacetList(url.searchParams.get("categories"));
  try {
    const result = await rpc.call(
      "clientMods.search",
      {
        ...(provider ? { provider } : {}),
        query: q,
        limit,
        ...(loader ? { loader } : {}),
        ...(unfiltered ? {} : mcVersion ? { mcVersion } : {}),
        ...(sort ? { sort } : {}),
        ...(categories.length > 0 ? { categories } : {}),
        ...(unfiltered ? { includeAllSides: true } : {}),
      },
      { userId: me.session.user.id, requestId: randomUUID() },
    );
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message.slice(0, 200) }, { status: 502 });
  }
}

const SORTS = ["relevance", "downloads", "follows", "newest", "updated"] as const;
type Sort = (typeof SORTS)[number];

function parseSort(raw: string | null): Sort | null {
  return raw && (SORTS as readonly string[]).includes(raw)
    ? (raw as Sort)
    : null;
}

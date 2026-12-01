import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";
import {
  parseModFacetList,
  parseModIdOrSlug,
  parseModProviderId,
} from "@/lib/mod-search-inputs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Admin-only project detail proxy. The project slug or id arrives in
// the path so callers can `fetch(/api/admin/mods/project/${slug})` from
// a client component without serializing it elsewhere.
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new NextResponse("forbidden", { status: 403 });
  }
  const { id: rawId } = await ctx.params;
  const id = parseModIdOrSlug(rawId);
  if (!id) return new NextResponse("invalid id", { status: 400 });
  // `?unfiltered=1` drops the loader/version filters so the version picker
  // shows every release the project ships (the UI still flags mismatches).
  const url = new URL(req.url);
  const provider = parseModProviderId(url.searchParams.get("provider"));
  if (provider === null) {
    return new NextResponse("unknown provider", { status: 400 });
  }
  const unfiltered = url.searchParams.get("unfiltered") === "1";
  const loaders = unfiltered
    ? []
    : parseModFacetList(url.searchParams.get("loaders"));
  const gameVersions = unfiltered
    ? []
    : parseModFacetList(url.searchParams.get("gameVersions"));
  try {
    const result = await rpc.call(
      "mods.getProject",
      {
        ...(provider ? { provider } : {}),
        idOrSlug: id,
        ...(unfiltered || loaders.length > 0 ? { loaders } : {}),
        ...(unfiltered || gameVersions.length > 0 ? { gameVersions } : {}),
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

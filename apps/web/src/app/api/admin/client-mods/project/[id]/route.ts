import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";
import { isClientPackLoader } from "@beacon/shared/client-pack";
import {
  parseModIdOrSlug,
  parsePlayerModProviderId,
} from "@/lib/mod-search-inputs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Admin-only client-mod project detail proxy. The builder calls this to
// resolve a mod's downloadable file (URL + hashes) before adding it to
// the draft. Mirrors /api/admin/mods/project/[id] for server plugins.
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
  const url = new URL(req.url);
  const provider = parsePlayerModProviderId(url.searchParams.get("provider"));
  if (provider === null) {
    return new NextResponse("unknown provider", { status: 400 });
  }
  const loaderParam = url.searchParams.get("loader") ?? "";
  const loader = isClientPackLoader(loaderParam) ? loaderParam : undefined;
  try {
    const result = await rpc.call(
      "clientMods.getProject",
      { ...(provider ? { provider } : {}), idOrSlug: id, loader },
      { userId: me.session.user.id, requestId: randomUUID() },
    );
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message.slice(0, 200) }, { status: 502 });
  }
}

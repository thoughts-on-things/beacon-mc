import { NextResponse } from "next/server";

import { buildMrpack } from "@beacon/shared/client-pack-mrpack";
import { db } from "@/db/client";
import { resolveRequester } from "@/lib/requester";
import { getServedLoadout, loadoutToClientPack } from "@/lib/client-pack";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Player-facing `.mrpack` download for one loadout's client pack. Public
// when the loadout is `shared` (the Discord link); otherwise restricted to
// approved members. The archive is built on the fly from the snapshot
// stored on the loadout — no Modrinth call, no privileged op — so this
// stays in `web` and reads sqlite directly.
export async function GET(
  req: Request,
  ctx: { params: Promise<{ loadoutId: string }> },
): Promise<Response> {
  const { loadoutId } = await ctx.params;
  const loadout = getServedLoadout(db, loadoutId);
  if (!loadout) {
    return new NextResponse("not found", { status: 404 });
  }
  if (!loadout.shared) {
    // Member-only: an approved web session OR an approved launcher session.
    const requester = await resolveRequester(req);
    if (requester?.status !== "approved") {
      return new NextResponse("forbidden", { status: 403 });
    }
  }

  const pack = loadoutToClientPack(loadout);
  if (!pack) {
    return new NextResponse("no client pack for this loadout", { status: 404 });
  }

  const bytes = Buffer.from(buildMrpack(pack));
  const fileName = `beacon-${pack.hash || "client"}.mrpack`;
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "content-type": "application/x-modrinth-modpack+zip",
      "content-disposition": `attachment; filename="${fileName}"`,
      "content-length": String(bytes.byteLength),
      // The pack tracks the live loadout, so don't let a CDN/browser pin a
      // stale archive — the hash in the filename still lets clients dedupe.
      "cache-control": "no-store",
    },
  });
}

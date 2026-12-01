import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Admin-only catalog proxy for the mods hub's loadout switcher. Returns the
// installed-mod catalog + available updates for a specific loadout (resolved
// from its SAVED mod set + declared loader/MC), so switching loadouts can
// surface that loadout's upgrades without a full page load.
export async function POST(req: Request): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new NextResponse("forbidden", { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new NextResponse("invalid body", { status: 400 });
  }
  const input = body as { loadoutId?: unknown };
  const loadoutId =
    typeof input.loadoutId === "string" && input.loadoutId.length <= 40
      ? input.loadoutId
      : undefined;
  if (!loadoutId) {
    return new NextResponse("loadoutId is required", { status: 400 });
  }

  try {
    const result = await rpc.call(
      "mods.getCatalog",
      { loadoutId },
      { userId: me.session.user.id, requestId: randomUUID() },
    );
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message.slice(0, 200) }, { status: 502 });
  }
}

import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Tail of the upgrade-helper container's logs, for the failure view on
// /admin/updates. Returns `{ log: null }` whenever there is nothing to show
// (no helper, admin-rpc unreachable) — the UI simply omits the section.
export async function GET(): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new Response("forbidden", { status: 403 });
  }

  try {
    const res = await rpc.call(
      "system.upgradeLog",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return NextResponse.json(res, { headers: { "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ log: null }, { headers: { "cache-control": "no-store" } });
  }
}

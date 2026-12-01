import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Plain route (not a server action) for the same reason as ./status: action
// IDs go stale across the web-image restart an upgrade causes, while routes
// survive rebuilds. Cancelling is exactly the moment the stack may be
// mid-restart.
export async function POST(): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new Response("forbidden", { status: 403 });
  }

  try {
    const res = await rpc.call(
      "system.cancelUpgrade",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return NextResponse.json(res, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      {
        cancelled: false,
        reason:
          err instanceof Error ? err.message : "Could not reach admin-rpc to cancel.",
        status: null,
      },
      { status: 502 },
    );
  }
}

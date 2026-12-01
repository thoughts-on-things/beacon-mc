import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import { rpc } from "@/lib/rpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Which mod providers this beacon can search right now. Registration is
// static; availability is runtime state on the beacon (CurseForge needs
// CF_API_KEY), so the picker asks the RPC layer rather than assuming.
export async function GET(): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new NextResponse("forbidden", { status: 403 });
  }
  try {
    const result = await rpc.call(
      "mods.providers",
      {},
      { userId: me.session.user.id, requestId: randomUUID() },
    );
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message.slice(0, 200) }, { status: 502 });
  }
}

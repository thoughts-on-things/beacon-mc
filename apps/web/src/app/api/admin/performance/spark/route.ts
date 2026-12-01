import { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { rpc, RpcError } from "@/lib/rpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Adds/removes spark from the active loadout and applies it (an audited
// recreate). Admin-gated; `web` relays the `spark.setEnabled` verb — the
// loadout stays the source of truth for the mod set.
export async function POST(req: NextRequest): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new Response("forbidden", { status: 403 });
  }

  let enabled: boolean;
  try {
    const body = (await req.json()) as { enabled?: unknown };
    if (typeof body?.enabled !== "boolean") {
      return new Response(JSON.stringify({ error: "enabled (boolean) is required" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    enabled = body.enabled;
  } catch {
    return new Response(JSON.stringify({ error: "invalid body" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  try {
    const result = await rpc.call(
      "spark.setEnabled",
      { enabled },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] spark.setEnabled failed:", msg);
    return new Response(JSON.stringify({ error: msg }), {
      status: 503,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
}

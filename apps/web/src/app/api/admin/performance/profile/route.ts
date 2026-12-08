import { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { rpc, RpcError } from "@/lib/rpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Kicks off a short spark CPU profile and relays the uploaded report link.
// Admin-gated like the rest of /api/admin/*; `web` never talks to the game server — it
// relays the `spark.profile` verb, which runs start → wait → stop on admin-rpc
// and so blocks for the profile window (kept short, clamped server-side).
export async function POST(req: NextRequest): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new Response("forbidden", { status: 403 });
  }

  let durationSeconds: number | undefined;
  try {
    const body = (await req.json()) as { durationSeconds?: unknown };
    if (typeof body?.durationSeconds === "number") {
      durationSeconds = body.durationSeconds;
    }
  } catch {
    // No/invalid body — let the verb apply its default duration.
  }

  try {
    const result = await rpc.call(
      "spark.profile",
      { durationSeconds },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] spark.profile failed:", msg);
    return new Response(JSON.stringify({ error: msg }), {
      status: 503,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
}

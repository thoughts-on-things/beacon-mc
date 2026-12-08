import { NextRequest } from "next/server";
import {
  METRIC_RANGES,
  type MetricRange,
} from "@beacon/shared/server-metrics";
import { getCurrentUser } from "@/lib/session";
import { rpc, RpcError } from "@/lib/rpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Polled by the performance console to advance the live series and to swap
// ranges. A pure DB read on the admin-rpc side, so polling it every few
// seconds is cheap. Admin-gated like the rest of /api/admin/*; `web` never
// touches the game server or Docker directly, it relays the `system.metrics` verb.
export async function GET(req: NextRequest): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new Response("forbidden", { status: 403 });
  }

  const raw = new URL(req.url).searchParams.get("range");
  const range: MetricRange =
    raw && (METRIC_RANGES as readonly string[]).includes(raw)
      ? (raw as MetricRange)
      : "live";

  try {
    const data = await rpc.call(
      "system.metrics",
      { range },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return Response.json(data, {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] system.metrics failed:", msg);
    // admin-rpc unreachable: 503 so the client keeps its current series and
    // shows a soft "reconnecting" rather than wiping the chart.
    return new Response(JSON.stringify({ error: msg }), {
      status: 503,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
}

// Client-polled Vantage renderer status for the /map banner. A thin
// pass-through to the `map.status` RPC: cheap, session-gated, and
// returned as JSON so a `useEffect` poll doesn't need to bring in the
// server-action plumbing.

import { NextResponse } from "next/server";

import { getSessionLite } from "@/lib/session";
import { rpc, RpcError } from "@/lib/rpc";

export const dynamic = "force-dynamic";

export async function GET() {
  const lite = await getSessionLite();
  if (!lite) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (lite.status === "revoked") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const status = await rpc.call(
      "map.status",
      {},
      { userId: lite.userId, requestId: crypto.randomUUID() },
    );
    return NextResponse.json(status);
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    return NextResponse.json(
      {
        state: "disabled",
        mode: "scheduled",
        version: "",
        lastExitCode: null,
        mapIds: [],
        lastMessage: `Renderer status unavailable: ${msg}`,
        updatedAt: Date.now(),
        renderProgress: null,
        lastRenderedAt: null,
        renderStartedAt: null,
        lastRenderDurationMs: null,
      },
      { status: 200 },
    );
  }
}

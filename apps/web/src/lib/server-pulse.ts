import "server-only";
import type { WorldPulse } from "@beacon/shared/server-pulse";
import { requireEnv } from "@beacon/shared/util";

export type { WorldPulse };

// Proxies the admin-rpc `GET /server/pulse` endpoint: `web` holds no server
// credentials, so world telemetry comes back across the privilege boundary.
// Mirrors `lib/presence.ts`: a network failure degrades to an explicit
// `available: false` payload rather than throwing.
export async function getWorldPulse(): Promise<WorldPulse> {
  try {
    const baseUrl = requireEnv("ADMIN_RPC_URL").replace(/\/$/, "");
    const res = await fetch(`${baseUrl}/server/pulse`, {
      headers: { authorization: `Bearer ${requireEnv("ADMIN_RPC_TOKEN")}` },
      cache: "no-store",
      // Bound the wait: a hung admin-rpc must not hang the page render.
      signal: AbortSignal.timeout(8000),
    });
    return (await res.json()) as WorldPulse;
  } catch (err) {
    return {
      checkedAt: new Date().toISOString(),
      available: false,
      sleeping: false,
      // admin-rpc is unreachable, so the live loader is unknown: assume
      // the default. The card renders the `available: false` banner in
      // this branch, so neither field is actually read.
      tpsSupported: true,
      loaderLabel: "Paper",
      tps: null,
      dayTime: null,
      dayNumber: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

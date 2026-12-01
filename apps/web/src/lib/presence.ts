import "server-only";
import type {
  PlayerVitals,
  PresencePlayer,
  ServerPresence,
} from "@beacon/shared/server-presence";
import { requireEnv } from "@beacon/shared/util";

export type { ServerPresence, PresencePlayer, PlayerVitals };

export async function getServerPresence(): Promise<ServerPresence> {
  try {
    const baseUrl = requireEnv("ADMIN_RPC_URL").replace(/\/$/, "");
    const res = await fetch(`${baseUrl}/server/presence`, {
      headers: { authorization: `Bearer ${requireEnv("ADMIN_RPC_TOKEN")}` },
      cache: "no-store",
      // Bound the wait: a hung admin-rpc must not hang the page render.
      signal: AbortSignal.timeout(8000),
    });
    return (await res.json()) as ServerPresence;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      checkedAt: new Date().toISOString(),
      source: "unavailable",
      online: [],
      recent: [],
      error: message,
    };
  }
}

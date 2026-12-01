import "server-only";
import type { MinecraftServerStatus } from "@beacon/shared/server-status";
import { requireEnv } from "@beacon/shared/util";

export type { MinecraftServerStatus };

export async function getMinecraftStatus(): Promise<MinecraftServerStatus> {
  try {
    const baseUrl = requireEnv("ADMIN_RPC_URL").replace(/\/$/, "");
    const res = await fetch(`${baseUrl}/server/status`, {
      headers: {
        authorization: `Bearer ${requireEnv("ADMIN_RPC_TOKEN")}`,
      },
      cache: "no-store",
      // Bound the wait: a hung admin-rpc must not hang the page render.
      signal: AbortSignal.timeout(8000),
    });
    return (await res.json()) as MinecraftServerStatus;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return offlineStatus(message);
  }
}

function offlineStatus(error: string): MinecraftServerStatus {
  return {
    status: "offline",
    source: "ping",
    sleeping: false,
    stealth: false,
    checkedAt: new Date().toISOString(),
    latencyMs: null,
    version: { name: null, protocol: null },
    motd: null,
    players: { online: null, max: null, sample: [] },
    error,
    diagnostics: {
      host: process.env.ADMIN_RPC_URL ?? "admin-rpc",
      port: 8080,
      timeoutMs: 0,
    },
  };
}

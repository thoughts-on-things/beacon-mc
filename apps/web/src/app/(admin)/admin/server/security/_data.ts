import "server-only";
import type { VerbOutput } from "@beacon/shared/rpc";
import { rpc, RpcError } from "@/lib/rpc";

export type SecurityPosture = VerbOutput<"security.posture">;
export type SecurityConnections = VerbOutput<"security.connections">;
export type SecurityBanlist = VerbOutput<"security.banlist">;

export type SecurityConsoleData = {
  posture: SecurityPosture | null;
  connections: SecurityConnections | null;
  banlist: SecurityBanlist | null;
};

// First-paint bundle for the security console. Each source is independently
// guarded so one unreachable backend degrades that panel, not the whole page.
export async function loadSecurityConsole(
  userId: string,
): Promise<SecurityConsoleData> {
  const [posture, connections, banlist] = await Promise.all([
    call("security.posture", () => rpc.call("security.posture", {}, ctx(userId))),
    call("security.connections", () =>
      rpc.call("security.connections", { limit: 100 }, ctx(userId)),
    ),
    call("security.banlist", () => rpc.call("security.banlist", {}, ctx(userId))),
  ]);
  return { posture, connections, banlist };
}

function ctx(userId: string) {
  return { userId, requestId: crypto.randomUUID() };
}

async function call<T>(verb: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn(`[admin] ${verb} failed:`, msg);
    return null;
  }
}

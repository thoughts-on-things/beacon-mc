"use server";

import { requireAdmin } from "../auth-guards";
import { rpc, RpcError } from "../rpc";
import { readUpgradeStatusSnapshot } from "../upgrade-status";
import type { UpgradeStatus } from "@beacon/shared/upgrade-status";

export type ApplyUpgradeResult =
  | { ok: true; started: boolean; status: UpgradeStatus | null; reason: string | null }
  | { ok: false; error: string };

export async function applyUpgradeAction(
  target: string,
): Promise<ApplyUpgradeResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "system.applyUpgrade",
      { target },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return { ok: true, ...res };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof RpcError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : "Failed to start upgrade",
    };
  }
}

export type HostFleet = {
  beacons: Array<{
    project: string;
    version: string | null;
    running: boolean;
    self: boolean;
  }>;
  hostUpgrade: { project: string | null; target: string | null } | null;
};

// Sibling beacons on this host + the host-wide upgrade lock. Null when
// admin-rpc is unreachable; the page simply omits the fleet section.
export async function getHostFleetAction(): Promise<HostFleet | null> {
  const me = await requireAdmin();
  try {
    return await rpc.call(
      "system.hostFleet",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
  } catch {
    return null;
  }
}

// Returns null on any transport failure — expected mid-upgrade, since admin-rpc
// and web both restart. If the shared status file exists, return that direct
// snapshot so server renders after a web restart keep the progress UI instead
// of collapsing to the generic admin-rpc-unreachable state.
export async function getUpgradeStatusAction(): Promise<{
  active: boolean;
  status: UpgradeStatus | null;
} | null> {
  const me = await requireAdmin();
  try {
    return await rpc.call(
      "system.upgradeStatus",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
  } catch {
    const local = readUpgradeStatusSnapshot();
    return local.status ? local : null;
  }
}

import { existsSync, readFileSync } from "node:fs";

import {
  UPGRADE_STATUS_PATH,
  isUpgradeActive,
  parseUpgradeStatus,
  type UpgradeStatus,
} from "@beacon/shared/upgrade-status";

export type UpgradeStatusSnapshot = {
  active: boolean;
  status: UpgradeStatus | null;
};

export function readUpgradeStatusSnapshot(
  now = Date.now(),
  path = UPGRADE_STATUS_PATH,
): UpgradeStatusSnapshot {
  const status = readLocalUpgradeStatus(path);
  return { active: isUpgradeActive(status, now), status };
}

// The status file persists after an upgrade finishes — it's a record of the
// last attempt, not a live one. Only an *active* (in-flight) upgrade should
// drive the Updates panel; otherwise a leftover terminal status (e.g. a prior
// "succeeded" upgrade) would render the "Upgraded to X / Reload" box forever
// and mask the "Update to <latest>" button. The in-session Progress→Terminal
// flow is client state, so dropping the load-time status here doesn't affect it.
export function pendingUpgradeStatus(
  snapshot: UpgradeStatusSnapshot | null,
): UpgradeStatus | null {
  if (!snapshot?.active) return null;
  return snapshot.status;
}

function readLocalUpgradeStatus(path: string): UpgradeStatus | null {
  try {
    if (!existsSync(path)) return null;
    return parseUpgradeStatus(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// Cross-process contract for a web-triggered self-upgrade. The upgrade helper
// container outlives admin-rpc (which it recreates), so it — not admin-rpc —
// writes this file into the shared web-data volume. It doubles as a lock:
// while an upgrade is active, lifecycle ops and a second upgrade are refused.
// The CLI writes the matching shape from packages/cli/src/upgrade-status.ts;
// keep the field names in lock-step.

export const UPGRADE_STATUS_SCHEMA_VERSION = 1;
export const UPGRADE_STATUS_PATH = "/data/upgrade-status.json";

// No heartbeat within this window => the helper is presumed dead; the lock
// releases. Must exceed the helper's heartbeat interval and any slow phase.
export const UPGRADE_STALE_MS = 5 * 60 * 1000;

export type UpgradePhase =
  | "starting"
  | "pulling"
  | "recreating"
  | "waiting"
  | "succeeded"
  | "rolling-back"
  | "rolledback"
  | "failed";

export type UpgradeStatus = {
  schema: number;
  target: string;
  previous: string;
  phase: UpgradePhase;
  done: boolean;
  ok: boolean | null;
  message: string | null;
  error: string | null;
  startedAt: number;
  updatedAt: number;
  requestedByUserId: string | null;
};

const TERMINAL_PHASES: ReadonlySet<UpgradePhase> = new Set([
  "succeeded",
  "rolledback",
  "failed",
]);

export function isTerminalPhase(phase: UpgradePhase): boolean {
  return TERMINAL_PHASES.has(phase);
}

// Active = non-terminal with a fresh heartbeat. A stale non-terminal status
// (helper crashed) counts as inactive so the lock releases and retries work.
export function isUpgradeActive(
  status: UpgradeStatus | null,
  now: number,
): boolean {
  if (!status) return false;
  if (isTerminalPhase(status.phase)) return false;
  return now - status.updatedAt <= UPGRADE_STALE_MS;
}

export function parseUpgradeStatus(raw: string): UpgradeStatus | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.phase !== "string" || typeof v.target !== "string") return null;
  if (typeof v.updatedAt !== "number" || typeof v.startedAt !== "number") {
    return null;
  }
  return value as UpgradeStatus;
}

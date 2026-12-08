// Self-healing operator (op) reconciler.
//
// Sibling to the allowlist reconciler (allowlist-reconciler.ts) and built on the
// same principles. Where the allowlist reconciler converges the server's
// *whitelist* to the set of approved profiles, this converges the server's *op
// list* to the set of intended operators: approved admins with a verified
// Minecraft identity who haven't opted out of in-game op. "Operators from the
// web app are ops in Minecraft."
//
// It is the sole writer of the op-sync columns on user_profile
// (mc_op_sync_status / mc_op_sync_checked_at). The web app only ever resets
// mc_op_sync_status to "pending" (after a promote/opt-out toggle); only this
// code asserts "synced", and only once the server has confirmed the op.
//
// Honest state, never a false positive:
//   - If the server is unreachable we change nothing and retry next tick.
//   - We op by the already-verified profile (no Mojang round-trip), so there is
//     no "invalid" state like the allowlist has — the op either lands or we
//     retry "pending".
//   - The current server op set comes from ops.json (Minecraft has no "list
//     ops" command). If we can't read it we still op the intended set
//     (idempotent) but skip removals, so we never deop blindly.
//
// Safety valve mirrors the allowlist reconciler: never deop a populated op list
// down to nothing just because the intended set came back empty (a fresh or
// restoring DB). Refusing the mass-deop keeps the automation from stripping a
// whole server's ops on the boot tick; the next pass heals once the DB is sane.

import { eq } from "drizzle-orm";
import { scheduledJobs, userProfile } from "@beacon/shared/db";
import { COMMAND_SAFE_PLAYER_NAME_RE } from "@thoughts-on-things/beacon-minecraft/mc-identity";
import type { DB } from "../db/client.js";
import {
  converged,
  gameServer,
  ServerUnavailableError,
  type ServerConnection,
} from "./server/index.js";
import { isSmartSleepActive } from "./smart-sleep.js";
import { normalizeUuid, readServerOps, type ServerOp } from "./ops-file.js";

const RECONCILE_JOB = "op_reconcile";
// Steady-state cadence, matching the allowlist reconciler.
const TICK_MS = 2 * 60 * 1000;
// Post-boot tick, staggered a couple seconds after the allowlist reconciler's
// 10s boot tick so the two don't hammer the server in the same instant on startup.
const BOOT_TICK_MS = 12 * 1000;

// Re-assert the username at the command injection boundary even though the profile
// write validated it — a malformed row must never reach the wire as
// `op foo; stop`. Allows a Floodgate Bedrock name (`.Gamertag`); `op` resolves
// it from the server's profile cache once that player has joined, and until
// then the op stays pending and retries.
const MC_USERNAME = COMMAND_SAFE_PLAYER_NAME_RE;

export type OpReconcileSummary = {
  // False when the server was unreachable: we made no changes and will retry.
  serverReachable: boolean;
  intended: number;
  opped: number;
  added: number;
  removed: number;
};

const EMPTY_UNREACHABLE: OpReconcileSummary = {
  serverReachable: false,
  intended: 0,
  opped: 0,
  added: 0,
  removed: 0,
};

export type OpReconcilerDeps = {
  db: DB;
  // The server to converge. Defaults to the live connection.
  server?: ServerConnection;
  // Reads the server's current op set (ops.json). `null` means "unknown".
  readOps?: () => ServerOp[] | null;
  now?: () => Date;
  log?: (level: "info" | "warn" | "error", message: string) => void;
};

type ResolvedDeps = Required<Omit<OpReconcilerDeps, "server">> & {
  operators: ServerConnection["control"]["operators"];
};

function resolveDeps(deps: OpReconcilerDeps): ResolvedDeps {
  return {
    db: deps.db,
    operators: (deps.server ?? gameServer()).control.operators,
    readOps: deps.readOps ?? (() => readServerOps()),
    now: deps.now ?? (() => new Date()),
    log: deps.log ?? defaultLog,
  };
}

function defaultLog(level: "info" | "warn" | "error", message: string): void {
  const line = `[op-reconciler] ${message}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

type ProfileRow = {
  userId: string;
  mcUsername: string | null;
  mcUuid: string | null;
  role: string;
  status: string;
  mcOpOptOut: boolean;
  mcOpSyncStatus: string;
};

// One reconciliation pass. Exported for tests. Mutates user_profile op-sync
// columns and the running server's op list; never touches role/status/identity.
export async function reconcileOpsOnce(
  deps: OpReconcilerDeps,
): Promise<OpReconcileSummary> {
  const { db, operators, readOps, now, log } = resolveDeps(deps);

  // Intended operators: approved admins with a verified Minecraft identity who
  // haven't opted out. (Policy: only admins are eligible to be ops.)
  const rows = db
    .select({
      userId: userProfile.userId,
      mcUsername: userProfile.mcUsername,
      mcUuid: userProfile.mcUuid,
      role: userProfile.role,
      status: userProfile.status,
      mcOpOptOut: userProfile.mcOpOptOut,
      mcOpSyncStatus: userProfile.mcOpSyncStatus,
    })
    .from(userProfile)
    .all() as ProfileRow[];

  const eligible = rows.filter(
    (r) =>
      r.status === "approved" &&
      r.role === "admin" &&
      !!r.mcUsername &&
      !!r.mcUuid &&
      MC_USERNAME.test(r.mcUsername as string),
  );
  const intended = eligible.filter((r) => !r.mcOpOptOut);

  const summary: OpReconcileSummary = {
    serverReachable: true,
    intended: intended.length,
    opped: 0,
    added: 0,
    removed: 0,
  };

  // Current server op set. `null` = couldn't read; we then op the intended set
  // (idempotent) but skip the removal pass.
  const currentOps = readOps();
  const currentByUuid = new Map<string, ServerOp>();
  const currentByName = new Map<string, ServerOp>();
  if (currentOps) {
    for (const op of currentOps) {
      if (op.uuid) currentByUuid.set(normalizeUuid(op.uuid), op);
      currentByName.set(op.name.toLowerCase(), op);
    }
  }
  const intendedUuids = new Set(
    intended.map((r) => normalizeUuid(r.mcUuid as string)),
  );

  // 1. Op each intended operator that isn't already opped.
  for (const row of intended) {
    const name = row.mcUsername as string;
    const uuid = normalizeUuid(row.mcUuid as string);
    const present =
      currentOps !== null &&
      (currentByUuid.has(uuid) || currentByName.has(name.toLowerCase()));

    if (present) {
      summary.opped++;
      if (row.mcOpSyncStatus !== "synced") {
        recordOpState(db, row.userId, "synced", now());
      }
      continue;
    }

    try {
      const outcome = await operators.add(name);
      if (converged(outcome)) {
        summary.added++;
        summary.opped++;
        recordOpState(db, row.userId, "synced", now());
      } else {
        // e.g. "That player does not exist" (never joined in online mode):
        // keep pending and retry on a later tick.
        recordOpState(db, row.userId, "pending", now());
        log("warn", `op for "${name}" not confirmed: ${outcome.message}`);
      }
    } catch (err) {
      if (err instanceof ServerUnavailableError) {
        log("info", "server unreachable; deferring op reconcile to next tick");
        return { ...summary, serverReachable: false };
      }
      throw err;
    }
  }

  // 2. Deop anyone opped on the server who isn't an intended operator: admins
  //    who opted out, demoted/revoked accounts, or manual `/op`s. The DB is the
  //    authority. Skipped entirely when we couldn't read ops.json.
  if (currentOps !== null) {
    // Safety valve: refuse to deop a populated op list when there are NO
    // approved admins at all — a fresh or restoring DB, not a real "deop
    // everyone". Note this keys on `eligible` (admins that exist), not
    // `intended`: an admin deliberately opting out (intended empty, eligible
    // non-empty) is legitimate and must still converge.
    if (eligible.length === 0 && currentOps.length > 0) {
      log(
        "warn",
        `refusing to deop ${currentOps.length} operator(s): no approved admins in the DB (likely stale or restoring state)`,
      );
    } else {
      for (const op of currentOps) {
        const byUuid = op.uuid ? intendedUuids.has(normalizeUuid(op.uuid)) : false;
        const byName = intended.some(
          (r) => (r.mcUsername as string).toLowerCase() === op.name.toLowerCase(),
        );
        if (byUuid || byName) continue;
        // Never interpolate a malformed name onto the wire.
        if (!MC_USERNAME.test(op.name)) continue;
        try {
          const outcome = await operators.remove(op.name);
          if (converged(outcome)) {
            summary.removed++;
          } else {
            log("warn", `deop for "${op.name}" not confirmed: ${outcome.message}`);
          }
        } catch (err) {
          if (err instanceof ServerUnavailableError) {
            return { ...summary, serverReachable: false };
          }
          throw err;
        }
      }
    }
  }

  log(
    "info",
    `ops reconciled: ${summary.opped} opped, +${summary.added} -${summary.removed}`,
  );
  return summary;
}

function recordOpState(
  db: DB,
  userId: string,
  status: "pending" | "synced",
  at: Date,
): void {
  // Deliberately does NOT touch updatedAt — a reconcile is not a user-facing
  // edit of the profile.
  db.update(userProfile)
    .set({ mcOpSyncStatus: status, mcOpSyncCheckedAt: at })
    .where(eq(userProfile.userId, userId))
    .run();
}

// ---- scheduler + singleflight (mirrors the allowlist reconciler) ----

export type OpReconciler = {
  trigger: () => Promise<OpReconcileSummary>;
  stop: () => void;
};

export function startOpReconciler(deps: OpReconcilerDeps): OpReconciler {
  const { db, log, now } = resolveDeps(deps);
  let stopped = false;
  let inFlight: Promise<OpReconcileSummary> | null = null;
  let queued = false;

  const runAndRecord = async (): Promise<OpReconcileSummary> => {
    let status = "ok";
    try {
      const summary = await reconcileOpsOnce(deps);
      if (!summary.serverReachable) status = "server-unreachable";
      return summary;
    } catch (err) {
      status = "error";
      log(
        "error",
        `op reconcile failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    } finally {
      recordJobRun(db, status, now());
    }
  };

  const trigger = (): Promise<OpReconcileSummary> => {
    if (stopped) return Promise.resolve(EMPTY_UNREACHABLE);
    if (inFlight) {
      queued = true;
      return inFlight;
    }
    inFlight = runAndRecord().finally(() => {
      inFlight = null;
      if (queued && !stopped) {
        queued = false;
        void trigger();
      }
    });
    return inFlight;
  };

  const scheduledTrigger = () => {
    if (!isSmartSleepActive()) void trigger();
  };
  const bootTimer = setTimeout(scheduledTrigger, BOOT_TICK_MS);
  const interval = setInterval(scheduledTrigger, TICK_MS);
  bootTimer.unref?.();
  interval.unref?.();

  return {
    trigger,
    stop: () => {
      stopped = true;
      clearTimeout(bootTimer);
      clearInterval(interval);
    },
  };
}

function recordJobRun(db: DB, status: string, at: Date): void {
  db.insert(scheduledJobs)
    .values({ id: RECONCILE_JOB, lastRunAt: at, lastStatus: status })
    .onConflictDoUpdate({
      target: scheduledJobs.id,
      set: { lastRunAt: at, lastStatus: status },
    })
    .run();
}

// ---- process-wide singleton (set at boot; used by the verb + lifecycle) ----

let singleton: OpReconciler | null = null;

export function setOpReconciler(r: OpReconciler | null): void {
  singleton = r;
}

export function getOpReconciler(): OpReconciler | null {
  return singleton;
}

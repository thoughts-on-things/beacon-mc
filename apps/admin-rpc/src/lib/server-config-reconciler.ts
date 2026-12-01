// Self-healing server-config reconciler.
//
// Sibling to the allowlist (allowlist-reconciler.ts) and op (op-reconciler.ts)
// reconcilers, built on the same principles. Where those converge the server's
// whitelist / op list to the DB, this converges the live Minecraft container's
// ENV to the last-applied loadout state.
//
// Why it exists (docs/LOADOUTS_SOURCE_OF_TRUTH.md + docs/SELF_UPGRADE_STABILITY.md):
// the container's desired state is owned by admin-rpc's `lifecycle.recreate`,
// but `.env` (which admin-rpc cannot write) still seeds compose. So any plain
// `docker compose up` on the Minecraft container — a self-upgrade whose label
// guard fell open, an operator running compose by hand, a pre-managed-label
// install — recreates it from the stale `.env` and silently reverts the applied
// loadout (Fabric snaps back to Paper, mods vanish, MOTD resets). The
// `sh.beacon.managed` label that's supposed to stop that is self-perpetuatingly
// lost the moment it happens once (the compose-created container carries no
// label, so every future compose run reverts it again). Nothing healed it; the
// server just kept running the wrong config until a human clicked "Apply".
//
// This reconciler closes the loop: on boot and on a timer it re-applies exactly
// what was LAST applied (the `mc.managedEnv` cache) whenever the live container
// has drifted out of band from it — either in its env OR by losing the
// `sh.beacon.managed` label (the canonical signal that compose recreated it; it
// also catches image-only reverts like BEACON_JAVA_VERSION that the env diff
// can't see) — re-stamping the managed label in the process. It does NOT
// auto-apply un-applied loadout edits (that stays a manual "Apply"); it only
// restores the state the operator already chose.
//
// Honest, never destructive on a bad read:
//   - No baseline yet (cache empty, pre-first-apply) → nothing to converge to.
//   - Container stopped or missing → never auto-start; the operator stopped it.
//   - Inspect failed / empty env → treat as unknown, retry; never read "all
//     applied keys absent" as drift and bounce a healthy server.
//   - Upgrade in flight → lifecycle ops are paused; defer to the next tick.
//   - The recreate's own no-op gate is the final guard: if the derived env
//     already matches live, it skips the destructive recreate entirely.
//
// Backoff (in the scheduler): a heal that doesn't clear the drift (a recreate
// that rolls back) must not re-fire every tick — the retry interval grows to a
// cap until the drift clears, then resets.

import { scheduledJobs } from "@beacon/shared/db";
import { isBeaconManagedContainer } from "@beacon/shared/docker-labels";
import { computeOutOfBandEnvDrift } from "@beacon/shared/loadouts";
import {
  envArrayToMap,
  getManagedEnv,
} from "@beacon/shared/managed-env-service";

import type { DB } from "../db/client.js";
import { createDockerClient } from "./docker.js";
import { getExecutor } from "./operations-executor-singleton.js";
import type { EnqueueResult } from "./operations-executor.js";
import { upgradeStatusView } from "./upgrade.js";

const RECONCILE_JOB = "server_config_reconcile";
// Steady-state cadence. A tick is cheap (one inspect + a pure diff) and a no-op
// whenever the container matches what was applied, so 60s keeps a post-upgrade
// revert from sitting un-healed for long without adding meaningful load.
const TICK_MS = 60 * 1000;
// Post-boot tick, staggered after the allowlist (10s) and op (12s) reconcilers
// so the three don't hit the socket/RCON in the same instant on startup. A
// self-upgrade recreates admin-rpc while the helper is still finishing, so the
// boot tick often lands during an active upgrade and defers — the steady
// cadence then heals once the upgrade clears.
const BOOT_TICK_MS = 15 * 1000;
// Self-heal backoff: first retry after the base, doubling to the cap, so a
// recreate that keeps failing (e.g. a bad image) doesn't bounce the server
// every minute. Reset the moment the drift clears.
const BACKOFF_BASE_MS = 60 * 1000;
const BACKOFF_MAX_MS = 10 * 60 * 1000;

const SELF_HEAL_REASON =
  "self-heal: reconcile live server to the last-applied config";

export type ServerConfigReconcileAction =
  | "in-sync"
  | "reconcile-enqueued"
  | "skipped-op-running"
  | "skipped-upgrade"
  | "skipped-stopped"
  | "skipped-missing"
  | "skipped-no-baseline";

export type ServerConfigReconcileSummary = {
  action: ServerConfigReconcileAction;
  // The managed-namespace keys that diverged from the last-applied cache.
  driftKeys: string[];
};

export type ServerConfigReconcilerDeps = {
  db: DB;
  // Enqueue the self-heal recreate. Returns the executor's enqueue outcome;
  // may throw if an upgrade became active in the race after our own check
  // (the caller treats a throw as "deferred"). Default wires the process
  // executor singleton with the reconcile-to-applied args.
  enqueueReconcile?: () => EnqueueResult;
  // One atomic inspect of the Minecraft container: running-state, whether it
  // carries the `sh.beacon.managed` label, and resolved env — or null when the
  // container is missing / unreadable. Default hits the docker socket directly
  // (a fresh read, deliberately not the 30s live-env cache, so a just-reverted
  // container is detected promptly).
  inspectContainer?: () => Promise<{
    running: boolean;
    managed: boolean;
    env: Record<string, string>;
  } | null>;
  // The last-applied managed env — the state to converge to. Default reads the
  // mc.managedEnv cache.
  getLastApplied?: () => Record<string, string>;
  // Whether a host upgrade is mid-flight (the executor pauses lifecycle ops).
  isUpgradeActive?: (nowMs: number) => boolean;
  now?: () => Date;
  log?: (level: "info" | "warn" | "error", message: string) => void;
};

type ResolvedDeps = Required<ServerConfigReconcilerDeps>;

function defaultLog(
  level: "info" | "warn" | "error",
  message: string,
): void {
  const line = `[server-config-reconciler] ${message}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

async function defaultInspect(): Promise<{
  running: boolean;
  managed: boolean;
  env: Record<string, string>;
} | null> {
  const docker = createDockerClient();
  try {
    const raw = await docker.inspectRaw(
      process.env.MINECRAFT_CONTAINER ?? "minecraft",
    );
    return {
      running: raw.State?.Running === true,
      managed: isBeaconManagedContainer(
        raw.Config?.Labels as Record<string, string> | undefined,
      ),
      env: envArrayToMap(raw.Config?.Env),
    };
  } catch {
    return null;
  }
}

function resolveDeps(deps: ServerConfigReconcilerDeps): ResolvedDeps {
  return {
    db: deps.db,
    enqueueReconcile:
      deps.enqueueReconcile ??
      (() =>
        getExecutor().enqueue(
          "lifecycle.recreate",
          { reason: SELF_HEAL_REASON, reconcileToAppliedEnv: true },
          { requestedByUserId: null, requestId: null },
        )),
    inspectContainer: deps.inspectContainer ?? defaultInspect,
    getLastApplied: deps.getLastApplied ?? (() => getManagedEnv(deps.db)),
    isUpgradeActive:
      deps.isUpgradeActive ?? ((nowMs: number) => upgradeStatusView(nowMs).active),
    now: deps.now ?? (() => new Date()),
    log: deps.log ?? defaultLog,
  };
}

// One reconciliation pass. Exported for tests. Enqueues a self-heal recreate
// (through the executor, so it serialises with operator ops and the upgrade
// lock) when the live container has drifted from the last-applied cache. Pure
// of backoff state — the scheduler owns that.
export async function reconcileServerConfigOnce(
  deps: ServerConfigReconcilerDeps,
): Promise<ServerConfigReconcileSummary> {
  const { enqueueReconcile, inspectContainer, getLastApplied, isUpgradeActive, now, log } =
    resolveDeps(deps);

  if (isUpgradeActive(now().getTime())) {
    return { action: "skipped-upgrade", driftKeys: [] };
  }

  // No baseline → nothing to converge to. A fresh install runs compose-seeded
  // env that isn't "out of band"; matches computeOutOfBandEnvDrift's own guard.
  const lastApplied = getLastApplied();
  if (Object.keys(lastApplied).length === 0) {
    return { action: "skipped-no-baseline", driftKeys: [] };
  }

  const inspected = await inspectContainer();
  if (inspected === null) {
    // Missing / unreadable: a lifecycle.recreate would materialize it from the
    // host profile, but that belongs to an operator action, not a silent
    // background bounce. Retry next tick.
    return { action: "skipped-missing", driftKeys: [] };
  }
  if (!inspected.running) {
    // The operator stopped the server (or it's mid-boot). Never auto-start it.
    return { action: "skipped-stopped", driftKeys: [] };
  }
  // An empty env from a "running" container means the inspect raced a
  // restart or returned nothing — do NOT read every applied key as "missing"
  // and bounce a healthy server on a bad sample.
  if (Object.keys(inspected.env).length === 0) {
    return { action: "skipped-missing", driftKeys: [] };
  }

  const drift = computeOutOfBandEnvDrift(lastApplied, inspected.env);
  const driftKeys = drift.map((d) => d.key);
  // A compose recreate that reverted the container also dropped the managed
  // label (compose-created containers carry none). That's the canonical
  // out-of-band-revert signal, and it's the one the env diff can MISS: a
  // revert whose comparable env happens to match the applied state — an
  // image-only loadout (BEACON_JAVA_VERSION, stripped from Config.Env and so
  // invisible to the env diff), a modConfig-only loadout, or one matching the
  // .env seed — leaves no env drift but still lost the label. Healing
  // re-stamps it (and the recreate re-resolves the image), so the CLI stops
  // treating the container as unmanaged and a later plain `up` can't revert it
  // again. With an applied baseline present, a missing label IS drift.
  const labelMissing = !inspected.managed;
  if (drift.length === 0 && !labelMissing) {
    return { action: "in-sync", driftKeys: [] };
  }
  const reason = [
    driftKeys.length > 0 ? `env: ${driftKeys.join(", ")}` : null,
    labelMissing ? "managed label missing (recreated out of band)" : null,
  ]
    .filter(Boolean)
    .join("; ");

  try {
    const result = enqueueReconcile();
    if (result.alreadyRunning) {
      // An operator op (or a prior heal) is running; it will leave the
      // container in a known state. Re-check next tick.
      return { action: "skipped-op-running", driftKeys };
    }
    log(
      "warn",
      `live server drifted from the applied config (${reason}); enqueued self-heal recreate ${result.id}`,
    );
    return { action: "reconcile-enqueued", driftKeys };
  } catch (err) {
    // enqueue throws when an upgrade became active between our check above and
    // here — defer rather than fail.
    log(
      "info",
      `deferring self-heal: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { action: "skipped-upgrade", driftKeys };
  }
}

// ---- scheduler + singleflight + backoff (mirrors the op reconciler) ----

export type ServerConfigReconciler = {
  trigger: () => Promise<ServerConfigReconcileSummary>;
  stop: () => void;
};

const EMPTY_DEFERRED: ServerConfigReconcileSummary = {
  action: "skipped-upgrade",
  driftKeys: [],
};

export function startServerConfigReconciler(
  deps: ServerConfigReconcilerDeps,
): ServerConfigReconciler {
  const { db, log, now } = resolveDeps(deps);
  let stopped = false;
  let inFlight: Promise<ServerConfigReconcileSummary> | null = null;
  let queued = false;
  // Backoff state: a heal that doesn't clear the drift must not re-fire every
  // tick. `attempts` grows the interval; both reset the moment we read in-sync.
  let attempts = 0;
  let nextAllowedMs = 0;

  const runAndRecord = async (): Promise<ServerConfigReconcileSummary> => {
    if (now().getTime() < nextAllowedMs) {
      // Within the post-heal backoff window — don't re-enqueue yet.
      recordJobRun(db, "backoff", now());
      return { action: "skipped-op-running", driftKeys: [] };
    }
    let status = "ok";
    try {
      const summary = await reconcileServerConfigOnce(deps);
      if (summary.action === "in-sync") {
        attempts = 0;
        nextAllowedMs = 0;
      } else if (summary.action === "reconcile-enqueued") {
        attempts += 1;
        nextAllowedMs =
          now().getTime() +
          Math.min(BACKOFF_BASE_MS * 2 ** (attempts - 1), BACKOFF_MAX_MS);
        status = "reconciling";
      }
      return summary;
    } catch (err) {
      status = "error";
      log(
        "error",
        `server-config reconcile failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    } finally {
      recordJobRun(db, status, now());
    }
  };

  const trigger = (): Promise<ServerConfigReconcileSummary> => {
    if (stopped) return Promise.resolve(EMPTY_DEFERRED);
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

  const bootTimer = setTimeout(() => void trigger(), BOOT_TICK_MS);
  const interval = setInterval(() => void trigger(), TICK_MS);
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

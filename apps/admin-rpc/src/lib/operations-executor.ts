// Operations runtime: serial executor for long-running admin tasks.
// State lives in sqlite (the `operations` + `operation_log_entries`
// tables), so the web container can render progress without going down —
// it reads the same database that admin-rpc writes to.
//
// Concurrency model: one operation at a time. A second restart attempt
// while one is already running rejects at the `enqueue` boundary with
// `alreadyRunning: true` + the running op's id. The UI navigates to the
// running op's detail page instead of silently queueing.

import {
  appendOperationLog,
  cancelOperation,
  createOperation,
  finishOperation,
  findRunningOperation,
  getOperation,
  markRunningAsInterrupted,
  startOperation,
  updateOperationPhase,
} from "@beacon/shared/operations-service";
import type {
  CancelOperationResult,
  Operation,
} from "@beacon/shared/operations-service";
import type { OperationKind } from "@beacon/shared/db";
import {
  deriveContainerEnv,
  envArrayToMap,
  envEntryKey,
  getAppliedPropertiesLedger,
  getManagedEnv,
  isAllowedEnvKey,
  mergeManagedEnvPatch,
  resolveEffectiveType,
  resolveEffectiveVersion,
  setAppliedPropertiesLedger,
  setManagedEnv,
  validateEnvOverrides,
} from "@beacon/shared/managed-env-service";
import {
  applyPropertiesReset,
  computePropertiesReset,
  ledgerFromDeclaredEnv,
} from "@beacon/shared/server-properties";
import {
  BEACON_MANAGED_CONTAINER_LABEL,
  isBeaconManagedContainer,
} from "@beacon/shared/docker-labels";
import {
  classifyMinecraftVersionChange,
  compareMinecraftReleaseVersions,
  parseMinecraftReleaseVersion,
} from "@beacon/shared/minecraft-version";
import {
  compareWorldToRequestedVersion,
  readWorldVersionForLevel,
} from "./level-dat.js";
import {
  detectRequiredJavaFromLog,
  isBeaconInternalEnvKey,
  planJavaSelfHeal,
  SERVER_JAVA_OVERRIDE_ENV_KEY,
} from "@beacon/shared/java-runtime";
import {
  loaderRuntime,
  loaderSwitchNeedsWorldMigration,
  resolveActiveLoader,
  type ServerRuntimeId,
  worldStorageFamily,
  type ServerLoader,
} from "@beacon/shared/server-loader";
import { applyEnforcedEnv } from "@beacon/shared/server-env-spec";
import { applySmartSleepRuntimeEnv } from "@beacon/shared/smart-sleep";
import {
  minecraftHeapForLimit,
  minecraftMemoryLimit,
  parseMemToMiB,
} from "@beacon/shared/memory";
import {
  ensureActiveLoadout,
  getActiveLoadoutId,
  getAppliedLoadout,
  getLoadout,
  missingLoadoutPins,
  resolveRecreateEnv,
  saveLoadout,
  setActiveLoadoutId,
  setAppliedLoadout,
  shallowEqualEnv,
  type Loadout,
  type LoadoutEnvFields,
} from "@beacon/shared/loadouts-service";
import {
  getWorldVersion,
  recordWorldVersion,
  resolveActiveWorldName,
} from "@beacon/shared/worlds-service";
import {
  selectionFromEnv,
  serializeServerModsSelection,
} from "@beacon/shared/server-mods-service";
import { resolveCurseforgeContainerEnv } from "./curseforge-container-env.js";
import { resolveCustomModsContainerEnv } from "./custom-mods-container-env.js";
import { writePumpkinConfig } from "./pumpkin-config.js";
import { applyRuntimeShape, resolveRuntimeImage } from "./runtime-container.js";
import { applyBedrockCrossplayEnv } from "./bedrock-container-env.js";
import { stageSmartSleepPolicy } from "./smart-sleep.js";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import type { DB } from "../db/client.js";
import {
  getContainerHostProfile,
  setContainerHostProfile,
} from "@beacon/shared/container-profile-service";
import { isDockerNotFoundError } from "./docker.js";
import type {
  ContainerInspect,
  ContainerRawInspect,
  DockerClient,
} from "./docker.js";
import { startBootLogStream } from "./boot-log-stream.js";
import { isValidWorldName, worldExistsOnDisk } from "./worlds-fs.js";
import {
  detectForbiddenSymlinkFromLog,
  sanitizeWorldForBoot,
  sanitizeWorldSymlinks,
  worldScanRoots,
} from "./world-symlinks.js";
import { upgradeStatusView } from "./upgrade.js";
import { getAllowlistReconciler } from "./allowlist-reconciler.js";
import { writeModConfigFiles } from "./mod-config-writer.js";
import {
  loaderUsesPaperGlobalConfig,
  writePaperHardeningConfig,
} from "./paper-hardening.js";
import {
  isNetworkHardeningEnabled,
  setNetworkHardeningApplied,
} from "./security-config.js";
import {
  getLiveContainerEnv,
  invalidateLiveContainerEnvCache,
} from "./live-container-env.js";
import { modConfigEqual } from "@beacon/shared/mod-config";
import { SIMPLE_VOICE_CHAT_PORT } from "@beacon/shared/voice-chat";
import { BEDROCK_PORT } from "@beacon/shared/bedrock-crossplay";
import type { ServerControl } from "./server/index.js";

export type OperationContext = {
  operationId: string;
  args: unknown;
  // Append a log entry under the current phase. UI streams these.
  log: (level: "info" | "warn" | "error", message: string) => void;
  // Move to a new phase. Also emits a log entry so the SSE stream picks
  // up the transition without an extra DB poll.
  phase: (label: string, progress?: number | null) => void;
  docker: DockerClient;
  // The slice of the server's management surface an operation needs: `ping`
  // confirms Minecraft is back after a boot, `broadcast` warns players before
  // a restart.
  server: OperationServer;
  db: DB;
  // Test-injectable wall sleep. Handlers should call this instead of
  // raw `setTimeout` so unit tests can stub it.
  sleep(ms: number): Promise<void>;
  // Best-effort post-commit hook for sidecars that derive state from
  // managed env. It runs after a recreate has booted healthy and the
  // managed-env row has been persisted.
  onManagedEnvApplied?: (event: ManagedEnvAppliedEvent) => Promise<void>;
};

export type OperationServer = Pick<ServerControl, "ping" | "broadcast">;

export type OperationHandler = (
  ctx: OperationContext,
) => Promise<unknown>;

export type ManagedEnvAppliedEvent = {
  previous: Record<string, string>;
  next: Record<string, string>;
  incoming: Record<string, string>;
};

export type ExecutorDeps = {
  docker: DockerClient;
  server: OperationServer;
  handlers: Partial<Record<OperationKind, OperationHandler>>;
  onManagedEnvApplied?: (
    ctx: OperationContext,
    event: ManagedEnvAppliedEvent,
  ) => Promise<void>;
  // For tests: wall clock is injected so we can assert timestamps
  // without sleeping.
  now?: () => Date;
  // Real-clock sleeper. Tests can stub this with a no-op so the
  // warning-phase countdown doesn't actually wait, while production
  // gets accurate sub-second delays.
  sleep?: (ms: number) => Promise<void>;
};

export type EnqueueResult =
  | { id: string; alreadyRunning: false }
  | { id: string; alreadyRunning: true; runningOp: Operation };

export class OperationsExecutor {
  private current: Promise<void> | null = null;
  private currentOperationId: string | null = null;
  private currentAbort: AbortController | null = null;
  private readonly handlers: Partial<Record<OperationKind, OperationHandler>>;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly db: DB,
    private readonly deps: ExecutorDeps,
  ) {
    this.handlers = deps.handlers;
    this.sleep =
      deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  }

  // Boot recovery. Run once before accepting new work.
  recoverInterrupted(): number {
    return markRunningAsInterrupted(this.db, { now: this.deps.now });
  }

  // Returns the new operation id, OR: if another op is already running —
  // the id of the running one with `alreadyRunning=true`. Callers surface
  // this to the UI so the admin sees the in-progress op and doesn't
  // accidentally queue a second.
  enqueue(
    kind: OperationKind,
    args: unknown,
    options: {
      requestedByUserId: string | null;
      requestId: string | null;
    },
  ): EnqueueResult {
    // Cross-process lock: an upgrade runs in a detached helper that recreates
    // this process, so the status file (not the in-process guard) is the lock.
    const nowMs = (this.deps.now?.() ?? new Date()).getTime();
    if (upgradeStatusView(nowMs).active) {
      throw new Error(
        "A Beacon upgrade is in progress; lifecycle operations are paused until it finishes.",
      );
    }
    if (this.current && this.currentOperationId) {
      const current = getOperation(this.db, this.currentOperationId);
      if (current) {
        return { id: current.id, alreadyRunning: true, runningOp: current };
      }
    }
    const running = findRunningOperation(this.db);
    if (running) {
      return { id: running.id, alreadyRunning: true, runningOp: running };
    }
    const op = createOperation(this.db, {
      kind,
      requestedByUserId: options.requestedByUserId,
      requestId: options.requestId,
      args,
      now: this.deps.now,
    });
    this.spawn(op.id);
    return { id: op.id, alreadyRunning: false };
  }

  cancel(
    id: string,
    options: { reason?: string } = {},
  ): CancelOperationResult {
    const result = cancelOperation(this.db, id, {
      reason: options.reason ?? "canceled by admin before the disruptive phase",
      requirePhase: "warning",
      now: this.deps.now,
    });
    if (result.canceled && this.currentOperationId === id) {
      this.currentAbort?.abort();
    }
    return result;
  }

  // Exposed for tests that want to await completion.
  async waitForIdle(): Promise<void> {
    if (this.current) await this.current;
  }

  isRunning(): boolean {
    if (this.current && this.currentOperationId) {
      return getOperation(this.db, this.currentOperationId) != null;
    }
    return findRunningOperation(this.db) != null;
  }

  private spawn(id: string): void {
    const abort = new AbortController();
    this.currentOperationId = id;
    this.currentAbort = abort;
    this.current = this.runOne(id, abort.signal).finally(() => {
      if (this.currentOperationId === id) {
        this.current = null;
        this.currentOperationId = null;
        this.currentAbort = null;
      }
    });
  }

  private async runOne(id: string, signal: AbortSignal): Promise<void> {
    const started = startOperation(this.db, id, { now: this.deps.now });
    if (!started) return;

    const handler = this.handlers[started.kind];
    if (!handler) {
      const msg = `no handler registered for operation kind '${started.kind}'`;
      appendOperationLog(this.db, id, {
        level: "error",
        message: msg,
        now: this.deps.now,
      });
      finishOperation(
        this.db,
        id,
        { status: "failed", errorMessage: msg },
        { now: this.deps.now },
      );
      return;
    }

    const onManagedEnvApplied = this.deps.onManagedEnvApplied;
    let ctx: OperationContext;
    ctx = {
      operationId: id,
      args: parseArgs(started.argsJson),
      log: (level, message) => {
        throwIfCanceled(signal);
        const current = getOperation(this.db, id);
        appendOperationLog(this.db, id, {
          level,
          message,
          phase: current?.phase ?? null,
          now: this.deps.now,
        });
      },
      phase: (label, progress) => {
        throwIfCanceled(signal);
        updateOperationPhase(this.db, id, {
          phase: label,
          progress: progress ?? null,
        });
        appendOperationLog(this.db, id, {
          level: "info",
          message: `→ ${label}`,
          phase: label,
          now: this.deps.now,
        });
      },
      docker: this.deps.docker,
      server: this.deps.server,
      db: this.db,
      sleep: (ms) => this.sleepInterruptibly(ms, signal),
      onManagedEnvApplied: onManagedEnvApplied
        ? (event) => onManagedEnvApplied(ctx, event)
        : undefined,
    };

    try {
      const result = await handler(ctx);
      throwIfCanceled(signal);
      finishOperation(
        this.db,
        id,
        { status: "succeeded", result },
        { now: this.deps.now },
      );
    } catch (err) {
      if (err instanceof OperationCanceledError) {
        const current = getOperation(this.db, id);
        if (!current || current.status !== "canceled") {
          cancelOperation(this.db, id, {
            reason: "canceled before the disruptive phase",
            now: this.deps.now,
          });
        }
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      appendOperationLog(this.db, id, {
        level: "error",
        message,
        phase: getOperation(this.db, id)?.phase ?? null,
        now: this.deps.now,
      });
      finishOperation(
        this.db,
        id,
        { status: "failed", errorMessage: message },
        { now: this.deps.now },
      );
    }
  }

  private async sleepInterruptibly(
    ms: number,
    signal: AbortSignal,
  ): Promise<void> {
    throwIfCanceled(signal);
    await Promise.race([
      this.sleep(ms),
      new Promise<never>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new OperationCanceledError()),
          { once: true },
        );
      }),
    ]);
    throwIfCanceled(signal);
  }
}

class OperationCanceledError extends Error {
  constructor() {
    super("operation canceled");
  }
}

function throwIfCanceled(signal: AbortSignal): void {
  if (signal.aborted) throw new OperationCanceledError();
}

function parseArgs(json: string | null): unknown {
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

// ---- handlers ----

const MINECRAFT_CONTAINER = process.env.MINECRAFT_CONTAINER ?? "minecraft";

async function freshTargetWorldNameForDowngrade(
  incoming: Record<string, string>,
): Promise<string | null> {
  if (!Object.prototype.hasOwnProperty.call(incoming, "LEVEL")) return null;
  const targetName = (incoming.LEVEL ?? "").trim();
  if (!targetName || !isValidWorldName(targetName)) return null;

  const dataDir = process.env.DATA_DIR ?? "/mc-data";
  if (!existsSync(dataDir)) return null;

  try {
    // Any existing level.dat (regular file, dir, or symlink) means the world
    // carries save data — it is NOT fresh. Only a true ENOENT (no level.dat at
    // all) counts as fresh; a non-regular file is treated as not-fresh
    // (fail closed) rather than as a free pass to downgrade onto live data.
    await fs.stat(path.join(dataDir, targetName, "level.dat"));
    return null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? targetName : null;
  }
}

// The version to record for a world after a healthy boot. Prefers the world's
// REAL version from level.dat — the server rewrites it to the running version on
// load — so the per-world record reflects the bytes on disk, not a `VERSION` env
// that may have drifted (the divergence that lets a doomed downgrade through).
// Falls back to the env version when level.dat is unreadable or carries a
// non-release name (recordWorldVersion ignores non-release strings anyway).
async function resolveBootedWorldVersion(
  worldName: string,
  envVersion: string,
): Promise<string> {
  const real = await readWorldVersionForLevel(
    process.env.DATA_DIR ?? "/mc-data",
    worldName,
  );
  if (
    real?.versionName &&
    parseMinecraftReleaseVersion(real.versionName) !== null
  ) {
    return real.versionName;
  }
  return envVersion;
}

// ---- Version-downgrade safety (per-world) ----
//
// Downgrade safety is a property of the target WORLD, not of the live
// container: a recreate is safe whenever the world it will boot has only ever
// run a version <= the requested one. Comparing container versions alone
// (the old rule) wrongly blocked switching to a loadout whose own world was
// created on the older version — e.g. Paper 26.1.2 live, activating a Fabric
// 1.21.1 loadout with its own 1.21.1 world.
//
// Assessment, in order:
//   - the target world's REAL on-disk version (read from level.dat) is the
//     highest authority — it's what the server checks on boot, independent of
//     the `VERSION` env that can drift from the bytes. World newer than the
//     requested jar → blocked and NOT bypassable (no jar swap can load it).
//     World <= requested → allowed (booting upgrades it; also clears stale-env
//     false positives). Snapshot/pre-release world name (unorderable) → fall
//     through to the string-based steps below;
//   - not a known release-to-release downgrade → "none";
//   - target world has no level.dat (fresh / staged generation) → allowed;
//   - the per-world record (the worlds table's lastVersion, written after
//     every healthy recreate) shows the world last ran <= requested → allowed;
//   - transitional fallback for installs predating the record: the
//     managed-env cache (last-applied state) names this very world at a
//     compatible version → allowed;
//   - otherwise → blocked (bypassable, since the string heuristics can be stale).
//
// Shared between the recreate handler (authoritative, re-checked mid-flight)
// and the loadouts.activate verb (fail-fast at enqueue, BEFORE the backup
// phase eats minutes and the dialog has closed).
export type DowngradeAssessment =
  | { kind: "none" }
  | { kind: "allowed"; reason: string }
  // `bypassable` defaults to true (the string-based heuristics can be stale, so
  // an operator may override). The level.dat-proven block sets it false: the
  // world is physically newer than the jar, so no override can make it boot.
  | { kind: "blocked"; warning: string; bypassable?: boolean };

export async function assessVersionDowngrade(opts: {
  db: DB;
  effectivePatch: Record<string, string>;
  liveEnv: Record<string, string>;
  currentManaged: Record<string, string>;
}): Promise<DowngradeAssessment> {
  // The version the container will actually boot AFTER this patch applies: the
  // patch's VERSION when it sets one, otherwise the retained pin (current
  // managed, else the live container). Resolving the EFFECTIVE value — not just
  // `effectivePatch.VERSION` — matters because a patch can omit VERSION and keep
  // the current pin (buildConfigPatch does this for a legacy snapshot with no
  // managedEnv.VERSION). Keying off the patch alone would short-circuit to
  // "none" and skip the on-disk world check against the version that truly boots.
  const requested = (
    resolveEffectiveVersion(
      opts.effectivePatch,
      opts.currentManaged,
      opts.liveEnv,
    ) ?? ""
  ).trim();
  const current = (
    opts.liveEnv.VERSION ??
    opts.currentManaged.VERSION ??
    ""
  ).trim();
  if (!requested) return { kind: "none" };

  // The world the recreate will boot. Resolved once up front: it anchors both
  // the authoritative on-disk check and the per-world record/cache escapes.
  const targetWorld = resolveActiveWorldName({
    ...opts.liveEnv,
    ...opts.currentManaged,
    ...opts.effectivePatch,
  });

  // Highest authority: the version the target world ACTUALLY carries on disk,
  // read from its level.dat — the same check the server makes on boot. This is
  // independent of the `VERSION` env, which can drift from the bytes (an
  // out-of-band compose `up` / self-upgrade can boot a newer jar than the
  // managed env recorded). When the world is newer than the requested jar, no
  // jar swap can load it: a hard, un-bypassable block that catches the
  // env-vs-bytes divergence before a doomed recreate crash-loops. When it is
  // <= requested, booting upgrades it (version-safe), which also clears
  // false-positive blocks from a stale env cache.
  const dataDir = process.env.DATA_DIR ?? "/mc-data";
  const onDiskWorld = await readWorldVersionForLevel(dataDir, targetWorld);
  if (onDiskWorld) {
    const rel = compareWorldToRequestedVersion(onDiskWorld, requested);
    if (rel === "newer") {
      return {
        kind: "blocked",
        bypassable: false,
        warning:
          `Unsafe Minecraft version downgrade blocked: world '${targetWorld}' on disk is version ` +
          `${onDiskWorld.versionName}` +
          (onDiskWorld.dataVersion != null
            ? ` (data version ${onDiskWorld.dataVersion})`
            : "") +
          `, newer than the requested VERSION ${requested}. Minecraft can't load a world on a ` +
          `server older than the one that last wrote it, so this cannot boot. Boot VERSION ` +
          `${onDiskWorld.versionName} or newer, or restore a snapshot whose world matches.`,
      };
    }
    if (rel === "older-or-equal") {
      // The world is provably safe to boot at `requested`. Stay quiet on the
      // ordinary (non-downgrade) path; only surface the explicit allow when the
      // string heuristics WOULD have flagged a downgrade, so the override the
      // on-disk truth performed is visible in the log rather than silent.
      const looksLikeDowngrade =
        current.length > 0 &&
        classifyMinecraftVersionChange(current, requested).kind === "downgrade";
      if (!looksLikeDowngrade) return { kind: "none" };
      return {
        kind: "allowed",
        reason:
          `world '${targetWorld}' on disk is version ${onDiskWorld.versionName} ` +
          `(<= requested ${requested}), so booting ${requested} is version-safe ` +
          `despite the env suggesting a downgrade.`,
      };
    }
    // rel === "unknown": the world carries a snapshot/pre-release name that can't
    // be ordered against a release string — fall through to the legacy guard.
  }

  if (!current) {
    // No live or cached version to compare against (e.g. materializing a
    // missing container from a host profile, whose captured base env has
    // VERSION stripped) and no readable level.dat above. The per-world record
    // is the authority: refuse to boot an older server onto a world known to
    // have run newer. (A fresh target with no level.dat is allowed.)
    const freshTarget = await freshTargetWorldNameForDowngrade(
      opts.effectivePatch,
    );
    if (freshTarget) return { kind: "none" };
    const recorded = getWorldVersion(opts.db, targetWorld);
    if (
      recorded &&
      (compareMinecraftReleaseVersions(recorded, requested) ?? 1) > 0
    ) {
      return {
        kind: "blocked",
        warning:
          `Unsafe Minecraft version downgrade blocked: world '${targetWorld}' last ran VERSION ${recorded}, ` +
          `newer than requested VERSION ${requested}. Minecraft/Paper worlds are not downgrade-safe; ` +
          "restore a compatible backup, or resubmit with allowUnsafeVersionDowngrade=true to attempt it under recreate rollback.",
      };
    }
    return { kind: "none" };
  }

  const change = classifyMinecraftVersionChange(current, requested);
  if (change.kind !== "downgrade") return { kind: "none" };

  const warning =
    `Unsafe Minecraft version downgrade blocked: current VERSION ${change.current} ` +
    `is newer than requested VERSION ${change.target}. Minecraft/Paper worlds are not downgrade-safe; ` +
    "restore a compatible backup, or resubmit with allowUnsafeVersionDowngrade=true to attempt it under recreate rollback.";

  const freshTarget = await freshTargetWorldNameForDowngrade(opts.effectivePatch);
  if (freshTarget) {
    return {
      kind: "allowed",
      reason: `Minecraft version downgrade targets fresh world '${freshTarget}' with no level.dat; allowing create-on-activation.`,
    };
  }

  // If the LIVE container boots this very world at a newer release, the world
  // has already been exposed to that version — no record or cache may clear
  // the downgrade (they'd be stale, e.g. after an out-of-band boot). This
  // keeps same-world downgrades blocked; the per-world escapes below apply
  // when SWITCHING to a world that never saw the newer version.
  const liveWorld = resolveActiveWorldName(opts.liveEnv);
  const liveVersion = (opts.liveEnv.VERSION ?? "").trim();
  if (
    liveWorld === targetWorld &&
    parseMinecraftReleaseVersion(liveVersion) !== null &&
    (compareMinecraftReleaseVersions(liveVersion, requested) ?? 0) > 0
  ) {
    return { kind: "blocked", warning };
  }

  const recorded = getWorldVersion(opts.db, targetWorld);
  if (
    recorded &&
    (compareMinecraftReleaseVersions(recorded, requested) ?? 1) <= 0
  ) {
    return {
      kind: "allowed",
      reason: `target world '${targetWorld}' last ran ${recorded} (<= requested ${requested}); allowing the per-world-safe version change.`,
    };
  }

  // Installs that predate the per-world record: the managed-env cache is the
  // last-applied state — trust it when it names this very world at a
  // compatible version (e.g. recovering after an out-of-band compose revert).
  const cachedWorld = resolveActiveWorldName(opts.currentManaged);
  const cachedVersion = (opts.currentManaged.VERSION ?? "").trim();
  if (
    cachedWorld === targetWorld &&
    cachedVersion &&
    (compareMinecraftReleaseVersions(cachedVersion, requested) ?? 1) <= 0
  ) {
    return {
      kind: "allowed",
      reason: `target world '${targetWorld}' was last applied at ${cachedVersion} (<= requested ${requested}); allowing the per-world-safe version change.`,
    };
  }

  return { kind: "blocked", warning };
}

// ---- Loader world-format safety (per-world) ----
//
// The Bukkit family (Paper/Purpur/Folia) and the vanilla family (Vanilla +
// every mod loader) store a world's level.dat and dimensions differently
// (see worldStorageFamily). The hazard is DIRECTIONAL: switching a
// Bukkit-written world to a vanilla-family loader boots straight into
// "Overworld settings missing" and crash-loops until the recreate's server
// check times out and rolls back — minutes wasted on a switch that can never
// load this world. The reverse (vanilla/mod → Paper) is a supported,
// automatic conversion, so it is NOT blocked (loaderSwitchNeedsWorldMigration
// encodes the direction). This is the gap the loader pre-flight (loader-compat)
// doesn't cover: that check only proves the loader *binary* exists for the
// Minecraft version, not that the world can load.
//
// Assessment mirrors assessVersionDowngrade:
//   - the switch can reuse the world (same family, or the supported
//     vanilla→Bukkit conversion) → "none";
//   - target world has no data on disk (fresh / staged generation) → allowed;
//   - otherwise → blocked, bypassable with allowCrossFormatLoaderSwitch.
//
// Shared between the recreate handler (authoritative, re-checked mid-flight)
// and the loader.switch verb (fail-fast at enqueue, BEFORE the pre-switch
// backup eats minutes and the dialog has closed). Cheap on the common path:
// the pure family comparison short-circuits before any filesystem access, so
// only an actual cross-format recreate touches disk.
export type LoaderWorldCompat =
  | { kind: "none" }
  | { kind: "allowed"; reason: string }
  | { kind: "blocked"; warning: string };

export async function assessLoaderWorldCompat(opts: {
  fromLoader: ServerLoader;
  toLoader: ServerLoader;
  targetWorld: string;
  dataDir?: string;
}): Promise<LoaderWorldCompat> {
  const { fromLoader, toLoader, targetWorld } = opts;
  if (!loaderSwitchNeedsWorldMigration(fromLoader, toLoader)) {
    return { kind: "none" };
  }

  const dataDir = opts.dataDir ?? process.env.DATA_DIR ?? "/mc-data";
  // worldExistsOnDisk keys on `<world>/level.dat`; a missing data dir, an
  // invalid name, or a not-yet-generated (staged) world all read as absent,
  // which is exactly the "nothing to mismatch" case we allow.
  if (!(await worldExistsOnDisk(dataDir, targetWorld))) {
    return {
      kind: "allowed",
      reason:
        `Loader switch ${fromLoader.label} → ${toLoader.label} crosses world formats ` +
        `(${worldStorageFamily(fromLoader)} → ${worldStorageFamily(toLoader)}), but world ` +
        `'${targetWorld}' has no data on disk yet; a fresh world will be generated.`,
    };
  }

  return {
    kind: "blocked",
    warning:
      `Unsafe loader switch blocked: world '${targetWorld}' was written in the ` +
      `${worldStorageFamily(fromLoader)} format by ${fromLoader.label}, which ` +
      `${toLoader.label} (${worldStorageFamily(toLoader)} format) cannot load — the ` +
      `server crash-loops on boot with "Overworld settings missing". Switch to a fresh ` +
      `world, convert the world first, or resubmit with allowCrossFormatLoaderSwitch=true ` +
      `to attempt it under recreate rollback (which restores the container/env but cannot ` +
      `undo world data mutations).`,
  };
}

// Best-effort, time-boxed allowlist reconcile once the server is confirmed up.
// A fresh boot re-reads whitelist.json and re-resolves names against Mojang, so
// this is where we converge the running server to the approved set with no
// operator action. Never throws and never meaningfully delays the lifecycle op:
// if reconcile is slow or the reconciler isn't armed yet, we log and move on
// and the periodic tick catches up.
async function reconcileAllowlistAfterBoot(
  ctx: OperationContext,
): Promise<void> {
  const reconciler = getAllowlistReconciler();
  if (!reconciler) return;
  try {
    const summary = await Promise.race([
      reconciler.trigger(),
      new Promise<null>((resolve) => {
        const t = setTimeout(() => resolve(null), 15_000);
        t.unref?.();
      }),
    ]);
    if (!summary) {
      ctx.log("warn", "allowlist reconcile slow; will finish on the next tick");
    } else if (!summary.serverReachable) {
      ctx.log("info", "allowlist reconcile deferred (server not yet accepting commands)");
    } else {
      ctx.log(
        "info",
        `allowlist reconciled: ${summary.synced} synced, +${summary.added} -${summary.removed}, ${summary.invalid} invalid`,
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log("warn", `allowlist reconcile after boot failed (continuing): ${msg}`);
  }
}

// 3 minutes is generous for Paper boot but not absurd. Compose's
// `start_period: 2m` is the upper bound for a healthy boot; we pad
// 50% on top for slow disks.
const HEALTHCHECK_TIMEOUT_MS = 3 * 60 * 1000;

// Runs `wait` (a healthcheck wait, plus any post-boot verification) while
// forwarding the booting container's live logs into the operation log, so the
// activity page shows real boot progress instead of a frozen
// `→ waiting-healthcheck`. The streamer is best-effort and additive: it never
// throws into `wait`, and it's always torn down in the finally.
async function withBootLogStream<T>(
  ctx: OperationContext,
  containerName: string,
  wait: () => Promise<T>,
): Promise<T> {
  const stream = startBootLogStream({
    docker: ctx.docker,
    containerName,
    sinceMs: Date.now(),
    emit: ({ level, text }) => ctx.log(level, text),
  });
  try {
    return await wait();
  } finally {
    await stream.stop();
  }
}
// Paper writes its save-on-exit during the docker stop grace window.
// 60s covers a normal world; we pass `t=45` to docker.stop so SIGKILL
// fires inside our overall budget.
const STOP_TIMEOUT_MS = 60 * 1000;
const STOP_GRACE_SEC = 45;

// Countdown checkpoints (seconds before T-0) where the warning phase
// re-broadcasts the message. Chosen to give players a clear sense of
// urgency without spamming chat. Filtered against the total delay so a
// 30-second warning only fires "30s" and "10s" notices, not "60s".
const WARN_CHECKPOINTS_SEC = [600, 300, 120, 60, 30, 10, 3];

interface WarningArgs {
  delaySeconds?: number;
  warningMessage?: string;
  reason?: string | null;
}

// Broadcasts a heads-up message to in-game players on a countdown
// schedule and sleeps until the deadline. Idempotent on missing args:
// no delay = no-op. The phase is conditional so the UI's phase track
// only adds a "warning" step when the admin actually scheduled one.
export async function runWarningPhase(
  ctx: OperationContext,
  args: WarningArgs | null | undefined,
  what: string,
): Promise<void> {
  if (!args) return;
  const delay = Math.max(0, Math.floor(args.delaySeconds ?? 0));
  if (delay <= 0) return;

  ctx.phase("warning", 0.05);
  const baseMessage =
    (args.warningMessage ?? "").trim() ||
    `Server ${what} scheduled: please prepare to disconnect.`;
  ctx.log(
    "info",
    `Warning window: ${delay}s. Broadcasting "${baseMessage}" to all online players.`,
  );

  // Always send one broadcast right away so players notice immediately.
  await broadcastSafely(ctx, `[Admin] ${baseMessage} (${formatSeconds(delay)} remaining)`);

  let remaining = delay;
  const checkpoints = WARN_CHECKPOINTS_SEC.filter((c) => c < delay).sort(
    (a, b) => b - a,
  );
  for (const cp of checkpoints) {
    const sleepFor = remaining - cp;
    if (sleepFor > 0) {
      await ctx.sleep(sleepFor * 1000);
      remaining = cp;
    }
    await broadcastSafely(
      ctx,
      `[Admin] ${baseMessage} (${formatSeconds(remaining)} remaining)`,
    );
  }
  if (remaining > 0) {
    await ctx.sleep(remaining * 1000);
  }
  await broadcastSafely(ctx, `[Admin] ${baseMessage} (now)`);
}

// The user-visible "Minecraft is back" check. Container health alone can be
// `none` (an image without a healthcheck); answering a management ping is the
// application-level confirmation.
async function verifyServerResponding(ctx: OperationContext): Promise<void> {
  ctx.phase("verifying-server", 0.9);
  await ctx.server.ping();
  ctx.log("info", "server ping ok: Minecraft is accepting commands");
}

async function broadcastSafely(
  ctx: OperationContext,
  message: string,
): Promise<void> {
  try {
    await ctx.server.broadcast({ text: message, color: "yellow", bold: true });
    ctx.log("info", `broadcast: ${message}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Warning broadcasts are best-effort: if the server is down the
    // operation itself will catch it later. Don't fail the op just
    // because we couldn't message players.
    ctx.log("warn", `broadcast failed (continuing): ${msg}`);
  }
}

function formatSeconds(secs: number): string {
  if (secs >= 60) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return s === 0 ? `${m}m` : `${m}m ${s}s`;
  }
  return `${secs}s`;
}

export const lifecycleRestartHandler: OperationHandler = async (ctx) => {
  const containerName = MINECRAFT_CONTAINER;

  await runWarningPhase(ctx, (ctx.args ?? null) as WarningArgs | null, "restart");

  // 1. Snapshot pre-restart state for the audit trail.
  let before;
  try {
    before = await ctx.docker.inspect(containerName);
    ctx.log(
      "info",
      `restarting '${before.name}' (image ${before.image}); previous start at ${before.startedAt ?? "?"}`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.log("warn", `pre-restart inspect failed: ${message}`);
    // Continue: the restart itself might still succeed. If docker is
    // truly unavailable, the next step will fail and we'll record that.
  }

  // 2. Issue the restart. docker handles stop + start atomically; we
  //    don't wait for the full healthcheck here.
  ctx.phase("stopping", 0.2);
  await ctx.docker.restart(containerName, { timeoutSec: 30 });

  // 3. Wait for the container to come back healthy. Paper takes
  //    30-90s on a warm world.
  ctx.phase("waiting-healthcheck", 0.5);
  const after = await withBootLogStream(ctx, containerName, () =>
    ctx.docker.waitForHealthy(containerName, {
      timeoutMs: HEALTHCHECK_TIMEOUT_MS,
    }),
  );

  if (!after.running && after.state === "exited") {
    const tail = await ctx.docker
      .tailLogs(containerName, { lines: 50 })
      .catch((err) =>
        err instanceof Error ? `<no logs: ${err.message}>` : "<no logs>",
      );
    ctx.log(
      "error",
      `container exited (code=${after.exitCode}). last 50 lines:\n${tail}`,
    );
    throw new Error(`container exited after restart (code=${after.exitCode})`);
  }
  if (after.health === "unhealthy") {
    const tail = await ctx.docker
      .tailLogs(containerName, { lines: 50 })
      .catch((err) =>
        err instanceof Error ? `<no logs: ${err.message}>` : "<no logs>",
      );
    ctx.log(
      "error",
      `container reported unhealthy after restart. last 50 lines:\n${tail}`,
    );
    throw new Error("container unhealthy after restart");
  }

  // 4. The user-visible "MC is back" check.
  await verifyServerResponding(ctx);

  await reconcileAllowlistAfterBoot(ctx);

  return {
    containerId: after.id,
    image: after.image,
    health: after.health,
    startedAt: after.startedAt,
  };
};

// Stops the Minecraft container and confirms it exited cleanly. Idempotent:
// if the container is already stopped, `docker stop` returns 304 and we
// short-circuit success. Failure modes: the container is somehow still
// running after the grace window (likely stuck on save): we surface the
// last 50 lines of output and let docker SIGKILL it.
export const lifecycleStopHandler: OperationHandler = async (ctx) => {
  const containerName = MINECRAFT_CONTAINER;

  let before;
  try {
    before = await ctx.docker.inspect(containerName);
    ctx.log(
      "info",
      `stopping '${before.name}' (image ${before.image}); running=${before.running}`,
    );
    if (!before.running) {
      ctx.log("info", "container is already stopped: no-op");
      return {
        containerId: before.id,
        image: before.image,
        state: before.state,
        alreadyStopped: true,
      };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.log("warn", `pre-stop inspect failed: ${message}`);
  }

  // Only broadcast after we know the container is up: otherwise the
  // warning would silently fail and waste the configured delay.
  await runWarningPhase(ctx, (ctx.args ?? null) as WarningArgs | null, "stop");

  ctx.phase("stopping", 0.3);
  await ctx.docker.stop(containerName, { timeoutSec: STOP_GRACE_SEC });

  ctx.phase("verifying-stop", 0.8);
  const after = await ctx.docker.waitForStopped(containerName, {
    timeoutMs: STOP_TIMEOUT_MS,
  });
  if (after.running) {
    const tail = await ctx.docker
      .tailLogs(containerName, { lines: 50 })
      .catch((err) =>
        err instanceof Error ? `<no logs: ${err.message}>` : "<no logs>",
      );
    ctx.log(
      "error",
      `container still running after stop grace. last 50 lines:\n${tail}`,
    );
    throw new Error("container did not stop within the grace window");
  }

  ctx.log("info", `container stopped (exit code ${after.exitCode ?? "?"})`);
  return {
    containerId: after.id,
    image: after.image,
    state: after.state,
    exitCode: after.exitCode,
  };
};

// Starts a stopped Minecraft container and verifies it is accepting commands
// commands. Idempotent: if the container is already running we still
// run the healthcheck + server ping so the operation log includes a
// confirmed "we checked" record.
// Commit the recreate's desired state to the db: the active loadout's
// write-through (if the edit changed anything it owns), the active pointer (on
// an activate), and the managed-env cache. Called only AFTER a healthy boot (or
// on the no-op skip), so a failed recreate leaves all three exactly as they
// were — the invariant the late-persist preserves. Operations run serially, so
// nothing else writes these rows during the window.
function commitDesiredState(
  ctx: OperationContext,
  state: {
    loadoutToPersist: { loadout: Loadout; fields: LoadoutEnvFields } | null;
    pointerToSet: string | null;
    mergedManaged: Record<string, string>;
    // The world + VERSION the (now verified healthy, or already-running)
    // container boots, from the resolved container env. Feeds the per-world
    // version record the downgrade guard reads; non-release versions are
    // ignored by recordWorldVersion.
    bootedWorld: { name: string; version: string } | null;
    // Whether the active loadout was what this apply reconciled to. False on
    // bypassLoadout (snapshot restore): the loadout wasn't applied, so the
    // player-facing applied snapshot must keep describing what actually runs.
    snapshotApplied: boolean;
  },
): void {
  if (state.loadoutToPersist) {
    const { loadout, fields } = state.loadoutToPersist;
    // Carry name/description/createdByUserId forward; omitting the client-pack
    // fields makes saveLoadout merge them from the existing row (never wipes).
    saveLoadout(ctx.db, {
      id: loadout.id,
      name: loadout.name,
      description: loadout.description,
      worldName: fields.worldName,
      env: fields.env,
      modsEnv: fields.modsEnv,
      createdByUserId: loadout.createdByUserId,
    });
  }
  if (state.pointerToSet) {
    setActiveLoadoutId(ctx.db, state.pointerToSet);
  }
  setManagedEnv(ctx.db, state.mergedManaged);
  // The applied-properties ledger: which server.properties keys the declared
  // env now manages. The NEXT recreate diffs the previous ledger against its
  // declared env to write vanilla defaults back for keys that left the set.
  setAppliedPropertiesLedger(
    ctx.db,
    ledgerFromDeclaredEnv(state.mergedManaged),
  );
  if (state.bootedWorld) {
    recordWorldVersion(ctx.db, state.bootedWorld.name, state.bootedWorld.version);
  }
  // The applied-loadout snapshot players are served from (home Play, the
  // manifest routes). Written AFTER the loadout write-through + pointer move
  // above, so it captures exactly the state this apply reconciled to.
  if (state.snapshotApplied) {
    const activeId = getActiveLoadoutId(ctx.db);
    const active = activeId ? getLoadout(ctx.db, activeId) : null;
    if (active) setAppliedLoadout(ctx.db, active);
  }
  // The live container now runs this desired state (a real recreate just
  // booted it healthy, or the no-op gate confirmed it already matched). Drop
  // the short-lived live-env cache so the next drift / apply-plan read inspects
  // the real container instead of a pre-apply snapshot — otherwise the change
  // we just applied reads back as out-of-band drift until the cache TTL lapses.
  invalidateLiveContainerEnvCache();
}

// Reset server.properties keys that left the declared set back to their
// vanilla defaults, in the stopped window of a recreate. itzg only rewrites
// properties for env keys that are SET, so without this an un-declared key's
// old value would sit in the (data-dir-wide) file forever — cleared in every
// UI, still live on the server. Best-effort: a failure must not block the
// recreate; the properties drift probe surfaces anything left behind.
async function resetAbandonedProperties(
  ctx: OperationContext,
  previousLedger: readonly string[],
  declaredEnv: Record<string, string>,
): Promise<void> {
  const resets = computePropertiesReset(previousLedger, declaredEnv);
  if (resets.length === 0) return;
  const dataDir = process.env.DATA_DIR ?? "/mc-data";
  const file = path.join(dataDir, "server.properties");
  if (!existsSync(file)) return;
  try {
    const text = await fs.readFile(file, "utf8");
    const next = applyPropertiesReset(text, resets);
    for (const reset of resets) {
      if (reset.resetTo === null) {
        ctx.log(
          "warn",
          `server.properties: '${reset.property}' is no longer managed but has no known vanilla default; leaving the current value`,
        );
      } else {
        ctx.log(
          "info",
          `server.properties: '${reset.property}' no longer managed → reset to default '${reset.resetTo}'`,
        );
      }
    }
    if (next !== null) {
      await fs.writeFile(file, next, "utf8");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log("warn", `couldn't reset abandoned server.properties keys: ${msg}`);
  }
}

// Recreates the Minecraft container with merged env overrides. The
// recreate dance:
//   1. Inspect existing container (Config + HostConfig + NetworkingConfig).
//   2. Merge the patch onto the current managed env *in memory*: not
//      yet persisted. We accept partial patches: keys not in the patch
//      keep their existing managed value, so subsequent recreate calls
//      only need to pass what changed.
//   3. Build a fresh `Config.Env` array: existing entries + managed
//      overrides (last-write-wins per key).
//   4. Stop the existing container with the same grace as lifecycle.stop.
//   5. Rename it out of the way (so name doesn't conflict).
//   6. Create the new container under the canonical name, carrying
//      forward HostConfig + Networking (every network, with aliases)
//      verbatim from the inspect via EndpointsConfig.
//   7. Start the new container.
//   8. Wait for healthy + server ping.
//   9. Commit the desired state (commitDesiredState): the active loadout's
//      write-through (the edit), the active pointer (on an activate), and the
//      managed-env cache — only now, once the new container is verified
//      healthy; then remove the renamed old.
//
// Loadouts as the source of truth (docs/LOADOUTS_SOURCE_OF_TRUTH.md): the
// active loadout is the desired state, and this handler reconciles the
// container to it. `envOverrides` is the edit delta — resolveRecreateEnv folds
// it into the loadout (write-through) and derives the full env to apply.
//
// Rollback: if the new container fails to *create*, *start*, or *boot
// healthy*, we restore the previous container: remove the broken new
// one, rename the old back to the canonical name, and start it. Because the
// loadout write, pointer move, and managed-env cache are all persisted only at
// step 9, a failed recreate leaves the container AND every db record exactly
// as they were: the next recreate won't re-apply (or re-boot) the bad value.
// (Operations run serially, so nothing else writes these rows during this
// window: if an out-of-band writer is ever added, revisit this.)
export const lifecycleRecreateHandler: OperationHandler = async (ctx) => {
  const containerName = MINECRAFT_CONTAINER;
  const args = (ctx.args ?? {}) as {
    envOverrides?: Record<string, string>;
    reason?: string | null;
    delaySeconds?: number;
    warningMessage?: string;
    allowUnsafeVersionDowngrade?: boolean;
    // Bypass the cross-format loader-switch guard (Bukkit ↔ vanilla family on
    // an existing world). The loader.switch verb sets it from the operator's
    // explicit opt-in; the recreate rollback is still the safety net.
    allowCrossFormatLoaderSwitch?: boolean;
    // Loadouts-as-source-of-truth controls (internal callers only):
    //   activateLoadoutId — derive the desired env from this explicit loadout
    //     and move the active pointer to it on success (loadout.activate).
    //   bypassLoadout — apply envOverrides authoritatively, skipping the
    //     loadout derive/write-through (snapshot.restore: its patch carries a
    //     full replace + transient itzg directives that aren't loadout state).
    //   reconcileToAppliedEnv — re-apply the LAST-APPLIED managed env (the
    //     mc.managedEnv cache) to the container, re-stamping the managed label,
    //     WITHOUT touching declared state (no pointer move, no loadout
    //     write-through, no applied-snapshot update). The self-heal path: an
    //     out-of-band recreate (a plain `docker compose up`, an upgrade that
    //     reverted the container to .env) is converged back to what the
    //     operator already applied. Honors the no-op gate, so it never bounces
    //     a server that is already in sync. Un-applied loadout edits are NOT
    //     applied — that stays a manual "Apply".
    //   force — recreate even when the desired env already matches live
    //     (snapshot restore must reload world files even on an identical config).
    activateLoadoutId?: string;
    bypassLoadout?: boolean;
    reconcileToAppliedEnv?: boolean;
    force?: boolean;
  };

  await runWarningPhase(ctx, args, "recreate");

  // Phase 1: snapshot existing container state — or, when the container is
  // GONE (a manual `docker rm`, a half-finished teardown), synthesize its
  // shape from the stored host profile so the recreate can MATERIALIZE it
  // from declared state instead of dead-ending. First boot still belongs to
  // compose: with no profile there is nothing trustworthy to build from.
  ctx.phase("inspecting", 0.05);
  let oldRaw: ContainerRawInspect;
  let materializing = false;
  try {
    oldRaw = await ctx.docker.inspectRaw(containerName);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const profile = isDockerNotFoundError(err)
      ? getContainerHostProfile(ctx.db)
      : null;
    if (!profile) {
      throw new Error(
        `pre-recreate inspect failed: ${msg}` +
          (isDockerNotFoundError(err)
            ? "; no stored container profile to materialize from — bring the container up once (beacon deploy / docker compose up)"
            : ""),
      );
    }
    materializing = true;
    ctx.log(
      "warn",
      `container '${containerName}' is missing; materializing it from the stored host profile (captured ${new Date(profile.capturedAt).toISOString()}) + the declared state`,
    );
    oldRaw = {
      Id: "",
      Name: `/${containerName}`,
      Image: profile.image,
      Config: {
        Image: profile.image,
        Env: profile.baseEnv,
        Labels: profile.labels,
        ...(profile.healthcheck ? { Healthcheck: profile.healthcheck } : {}),
      },
      HostConfig: profile.hostConfig,
      NetworkSettings: {
        Networks: profile.networks as NonNullable<
          ContainerRawInspect["NetworkSettings"]
        >["Networks"],
      },
    };
  }
  if (!materializing) {
    ctx.log("info", `inspected '${oldRaw.Name}' (id=${oldRaw.Id.slice(0, 12)})`);
  }

  // An empty patch is allowed: it's a pure reconcile of the active loadout to
  // the container. If the resolved env already matches live (and no image swap
  // is needed), the no-op gate below skips the destructive recreate — a redundant
  // apply must not disconnect players. `lifecycle.restart` is the path to bounce
  // the server without an env change.
  const incoming = args.envOverrides ?? {};
  const liveEnv = envArrayToMap(oldRaw.Config?.Env);
  const currentManaged = getManagedEnv(ctx.db);
  // Read before commitDesiredState rewrites it: the previous apply's
  // server.properties ledger, diffed against the new declared env to find
  // keys whose file values need their vanilla default written back.
  const previousPropertiesLedger = getAppliedPropertiesLedger(ctx.db);

  // Capture the container's host-level shape (a real inspect only — never the
  // synthesized one) so a future recreate can materialize the container if it
  // goes missing. The base env keeps only entries outside Beacon's managed
  // namespace: the compose control plane (EULA, RCON_*) and operator extras;
  // everything else is derived from declared state at materialize time.
  // The runtime the old container runs. A switch to another runtime reshapes
  // the container (runtime-container.ts) instead of copying it forward.
  const fromRuntime: ServerRuntimeId = resolveActiveLoader(liveEnv).runtime;
  const previousProfile = getContainerHostProfile(ctx.db);
  if (!materializing) {
    const liveImage = oldRaw.Config?.Image ?? oldRaw.Image;
    setContainerHostProfile(ctx.db, {
      image: liveImage,
      // Remembered while the server runs another runtime, so switching back
      // to a Java loader returns to the operator's own itzg image.
      javaImage: fromRuntime === "itzg" ? liveImage : previousProfile?.javaImage,
      baseEnv: deriveContainerEnv(
        oldRaw.Config?.Env ?? [],
        {},
        Object.keys(currentManaged),
      ),
      labels: (oldRaw.Config?.Labels as Record<string, string>) ?? {},
      hostConfig: oldRaw.HostConfig ?? {},
      networks: oldRaw.NetworkSettings?.Networks ?? {},
      healthcheck: oldRaw.Config?.Healthcheck ?? null,
      capturedAt: Date.now(),
    });
  }

  // Reject a bad request up front — protected (EULA/RCON_*), enforced
  // (whitelist/online-mode), or malformed keys in the *submitted delta* — before
  // any derive/backfill side effect. The loadout write-through silently drops
  // these (they're never loadout state), so a post-derive check alone wouldn't
  // surface a caller trying to set them. Preserves the loud rejection the
  // settings form + callers rely on.
  const deltaCheck = validateEnvOverrides(incoming, {
    effectiveType: resolveEffectiveType(incoming, currentManaged, liveEnv),
    effectiveVersion: resolveEffectiveVersion(
      incoming,
      currentManaged,
      liveEnv,
    ),
  });
  if (!deltaCheck.ok) {
    throw new Error(`invalid env overrides: ${deltaCheck.reason}`);
  }

  // ---- Derive the desired env from the active loadout (the terraform
  // inversion; docs/LOADOUTS_SOURCE_OF_TRUTH.md). The active loadout is the
  // server's desired state and recreate reconciles the container to it.
  // `incoming` is the edit delta; resolveRecreateEnv folds it into the loadout
  // (write-through) and returns the full env patch to apply. The loadout write
  // + pointer move are committed LATE (after a healthy boot, in
  // commitDesiredState), so a failed recreate changes no db state. ----
  let effectivePatch: Record<string, string>;
  let loadoutToPersist: { loadout: Loadout; fields: LoadoutEnvFields } | null =
    null;
  let pointerToSet: string | null = null;
  // The per-mod config to materialize this recreate, from the loadout being
  // applied (the active loadout on an edit, the target on an activate). Left
  // undefined on a bypass restore — the restored data dir already carries its
  // files, and built-in feature config (voice) still reconciles from env.
  let modConfigForApply: Loadout["modConfig"] | undefined;

  // Self-heal under-specified loadouts. With full env derivation, a loadout
  // that doesn't pin TYPE/VERSION would boot itzg's defaults instead of what
  // the server currently runs. Legacy rows (saved before the editor
  // materialised both pins) get the live values folded into the delta, so
  // they write through to the loadout after a healthy boot — loud in the log,
  // permanent in the loadout.
  const healMissingPins = (target: Loadout): Record<string, string> => {
    const heal: Record<string, string> = {};
    for (const pin of missingLoadoutPins(target)) {
      const liveValue = (currentManaged[pin] ?? liveEnv[pin] ?? "").trim();
      if (liveValue && !(pin in incoming)) {
        heal[pin] = liveValue;
        ctx.log(
          "warn",
          `loadout '${target.name}' doesn't pin ${pin}; adopting the live value '${liveValue}' (written through to the loadout)`,
        );
      }
    }
    return heal;
  };

  if (args.bypassLoadout) {
    // Authoritative apply (snapshot restore): the patch is already a full
    // replace and carries transient directives, so it opts out of the derive.
    effectivePatch = incoming;
  } else if (args.reconcileToAppliedEnv) {
    // Self-heal: re-apply exactly the last-applied managed env (the cache).
    // No delta and no loadout derive — `mergedManaged` below resolves to
    // `applyEnforcedEnv(currentManaged)`, so the container is converged back
    // to what was last applied (re-stamping the managed label) without
    // touching declared state. modConfig comes from the applied snapshot so
    // the no-op gate compares applied-against-applied (its files already
    // survive an out-of-band container recreate, which only resets env).
    effectivePatch = {};
    modConfigForApply = getAppliedLoadout(ctx.db)?.modConfig;
  } else if (args.activateLoadoutId) {
    // Switch desired state to an explicit loadout; the pointer moves to it only
    // on success (commitDesiredState).
    const target = getLoadout(ctx.db, args.activateLoadoutId);
    if (!target) {
      throw new Error(`loadout to activate not found: ${args.activateLoadoutId}`);
    }
    modConfigForApply = target.modConfig;
    const resolved = resolveRecreateEnv(
      target,
      { ...healMissingPins(target), ...incoming },
      currentManaged,
    );
    effectivePatch = resolved.effectivePatch;
    if (resolved.loadoutUpdate) {
      loadoutToPersist = { loadout: target, fields: resolved.loadoutUpdate };
    }
    pointerToSet = target.id;
  } else {
    // Edit path: enforce "always exactly one active loadout" (backfilling a
    // default captured from current live state when none exists), then derive +
    // write the edit through to the active loadout.
    //
    // Capture the live container's *recognised settings* (TYPE/VERSION/MEMORY/…)
    // overlaid with managed overrides. Filter the live side to ALLOWED_ENV_KEYS
    // so OS/itzg/image env (PATH, JAVA_HOME, LANG, HOSTNAME, …) never lands in
    // the loadout: capturing image-managed env would re-pin it on every recreate
    // (a latent fight with a future image swap) and clutter the editor. Managed
    // overrides are kept whole — they're already gated by validateEnvOverrides.
    // Mods + world come from the unfiltered env (those keys aren't in the
    // settings allowlist but are handled by their own fields).
    const liveSettings: Record<string, string> = {};
    for (const [k, v] of Object.entries(liveEnv)) {
      if (isAllowedEnvKey(k)) liveSettings[k] = v;
    }
    const mergedForSeed = { ...liveEnv, ...currentManaged };
    const active = ensureActiveLoadout(ctx.db, {
      name: "Default",
      description: null,
      managedEnv: { ...liveSettings, ...currentManaged },
      modsEnv: serializeServerModsSelection(selectionFromEnv(mergedForSeed)),
      worldName: resolveActiveWorldName(mergedForSeed),
    });
    modConfigForApply = active.modConfig;
    const resolved = resolveRecreateEnv(
      active,
      { ...healMissingPins(active), ...incoming },
      currentManaged,
    );
    effectivePatch = resolved.effectivePatch;
    if (resolved.loadoutUpdate) {
      loadoutToPersist = { loadout: active, fields: resolved.loadoutUpdate };
    }
  }

  // Validate the fully-resolved env that will actually run. Catches loadout-
  // level inconsistencies the delta check can't see — e.g. a stale FORGE_VERSION
  // left in the loadout after a TYPE edit. `effectiveType` is derived from the
  // resolved patch so loader-version keys gate against the loader that boots.
  const effectiveType = resolveEffectiveType(
    effectivePatch,
    currentManaged,
    liveEnv,
  );
  const effectiveVersion = resolveEffectiveVersion(
    effectivePatch,
    currentManaged,
    liveEnv,
  );
  const check = validateEnvOverrides(effectivePatch, {
    effectiveType,
    effectiveVersion,
  });
  if (!check.ok) {
    throw new Error(`invalid env overrides: ${check.reason}`);
  }

  const downgrade = await assessVersionDowngrade({
    db: ctx.db,
    effectivePatch,
    liveEnv,
    currentManaged,
  });
  if (downgrade.kind === "allowed") {
    ctx.log("info", downgrade.reason);
  } else if (downgrade.kind === "blocked") {
    // A level.dat-proven block (bypassable === false) is physically unbootable:
    // the world on disk is newer than the jar, so no operator override can make
    // it load. Refuse it regardless of allowUnsafeVersionDowngrade rather than
    // burn a recreate + rollback on a boot that cannot succeed. The string-based
    // heuristics (bypassable !== false) remain overridable.
    const bypassable = downgrade.bypassable !== false;
    if (!bypassable || !args.allowUnsafeVersionDowngrade) {
      throw new Error(downgrade.warning);
    }
    ctx.log(
      "warn",
      `${downgrade.warning} Bypass accepted; rollback can restore the previous container/env if boot fails, but it cannot undo world data mutations.`,
    );
  }

  // Loader world-format guard: refuse a Bukkit-family → vanilla-family loader
  // switch onto an existing world before the destructive recreate runs (the
  // reverse, vanilla → Bukkit, is a supported conversion and stays allowed).
  // This is the chokepoint every TYPE change passes through (the loader.switch
  // op, a cross-family loadout activation, a direct recreate), so the guard
  // holds regardless of the path.
  const loaderWorld = await assessLoaderWorldCompat({
    fromLoader: resolveActiveLoader({ ...liveEnv, ...currentManaged }),
    toLoader: resolveActiveLoader({
      ...liveEnv,
      ...currentManaged,
      ...effectivePatch,
    }),
    targetWorld: resolveActiveWorldName({
      ...liveEnv,
      ...currentManaged,
      ...effectivePatch,
    }),
  });
  if (loaderWorld.kind === "allowed") {
    ctx.log("info", loaderWorld.reason);
  } else if (loaderWorld.kind === "blocked") {
    if (!args.allowCrossFormatLoaderSwitch) {
      throw new Error(loaderWorld.warning);
    }
    ctx.log(
      "warn",
      `${loaderWorld.warning} Bypass accepted; the pre-switch backup is the restore path if the world won't load.`,
    );
  }

  // Merge the patch onto the current managed env in memory. Persisted
  // later (`setManagedEnv`), only after the new container boots healthy
  //: so a failed recreate doesn't strand a bad value in the DB.
  //
  // Then pin Beacon's enforced invariants over the top. This is the single
  // chokepoint every recreate passes through (direct settings applies, world
  // activation, loadout activation), so forcing them here guarantees the
  // server keeps verified Minecraft identities meaningful and always enforces
  // the allowlist.
  const mergedManaged = applyEnforcedEnv(
    mergeManagedEnvPatch(currentManaged, effectivePatch),
  );
  // Boot-safety guard: under full env derivation the container env carries
  // ONLY declared values, so a desired state that somehow lacks the loader or
  // version pins (a pre-pin snapshot restore, ancient managed data) would
  // boot itzg's defaults. Keep the live pins rather than silently changing
  // what the server runs. Loadout paths normally never hit this — the editor
  // materialises both pins and healMissingPins writes them through.
  for (const pin of ["TYPE", "VERSION"] as const) {
    if ((mergedManaged[pin] ?? "").trim()) continue;
    const liveValue = (liveEnv[pin] ?? "").trim();
    if (liveValue) {
      mergedManaged[pin] = liveValue;
      ctx.log(
        "warn",
        `desired state doesn't pin ${pin}; keeping the live value '${liveValue}'`,
      );
    }
  }
  if (Object.keys(incoming).length > 0) {
    const summary = Object.entries(incoming)
      .map(([k, v]) => `${k}=${v || "(unset)"}`)
      .join(", ");
    ctx.log("info", `applying env overrides: ${summary}`);
  } else {
    ctx.log(
      "info",
      `no new overrides; reconciling to ${Object.keys(mergedManaged).length} desired managed value(s)`,
    );
  }

  // Derive the container env from declared state instead of merging onto the
  // old container's env. Inheritance is what made cleared settings immortal:
  // a key deleted from the managed env had nothing left to override the old
  // container's value, so it rode every recreate forever (and the no-op gate
  // then skipped the recreate that would have removed it). The last-applied
  // cache keys ride along so previously-applied raw-editor keys are dropped
  // when no longer declared.
  const oldEnv = oldRaw.Config?.Env ?? [];
  const derivedEnv = applySmartSleepRuntimeEnv(
    deriveContainerEnv(oldEnv, mergedManaged, Object.keys(currentManaged)),
    mergedManaged,
  );
  // CurseForge server mods install through itzg's plain URL lists (MODS/
  // PLUGINS) resolved from the pinned files — the container itself never
  // needs a CurseForge key. Runs before anything destructive so a
  // resolution failure aborts with the old container untouched.
  // Custom mods (direct URLs / GitHub releases) are materialized into the
  // shared data dir's cache and appended as container paths, after the
  // CurseForge pass that owns MODS/PLUGINS. Same abort-before-destroy rule.
  // Bedrock crossplay then appends the Geyser + Floodgate downloads.
  const log = (level: Parameters<typeof ctx.log>[0], msg: string) =>
    ctx.log(level, msg);
  const newEnv = applyBedrockCrossplayEnv(
    await resolveCustomModsContainerEnv(
      await resolveCurseforgeContainerEnv(derivedEnv, log),
      ctx.db,
      log,
    ),
    log,
  );
  const newEnvMap = envArrayToMap(newEnv);
  // The world this recreate will boot, and where its files live on disk. Used
  // by the symlink sanitiser (pre-emptively below and as a boot self-heal) and
  // the post-boot commit. Resolved once so every step agrees on the target.
  const targetWorldName = resolveActiveWorldName(newEnvMap);
  const dataDir = process.env.DATA_DIR ?? "/mc-data";
  for (const k of Object.keys(mergedManaged)) {
    const before = liveEnv[k] ?? "(unset)";
    const after = newEnvMap[k] ?? "(unset)";
    if (before !== after) {
      ctx.log("info", `  ${k}: ${before} → ${after}`);
    }
  }
  // Keys the derivation removes outright (cleared settings, loadout swaps to
  // a smaller env, stale world-generation overlay values).
  for (const k of Object.keys(liveEnv)) {
    if (!(k in newEnvMap)) {
      ctx.log("info", `  ${k}: ${liveEnv[k] || "(empty)"} → (removed)`);
    }
  }

  // Resolve the JRE the new build needs. itzg picks the Java runtime from the
  // image *tag*, and recreate otherwise copies the running image verbatim, so
  // a loader/version switch can land on an incompatible Java (the NeoForge-on-
  // java25 boot failure). Derive from the post-merge TYPE+VERSION, honouring an
  // explicit BEACON_JAVA_VERSION override, and pull the target BEFORE we stop
  // anything: a destructive recreate must never tear down a healthy container
  // for an image that turns out to be unavailable.
  const currentImage = oldRaw.Config?.Image ?? oldRaw.Image;
  const targetLoader = resolveActiveLoader(newEnvMap);
  const toRuntime = targetLoader.runtime;
  if (toRuntime !== fromRuntime) {
    ctx.log("info", `server runtime: ${fromRuntime} → ${toRuntime}`);
  }
  // A runtime that serves one Minecraft version can't be asked for another:
  // the image would boot its own version and the declared one would lie.
  const fixedVersion = loaderRuntime(targetLoader).fixedMinecraftVersion;
  if (fixedVersion && newEnvMap.VERSION !== fixedVersion) {
    throw new Error(
      `${targetLoader.label} runs Minecraft ${fixedVersion} only, not ${newEnvMap.VERSION || "an unset version"}.`,
    );
  }
  const targetImage = resolveRuntimeImage({
    fromRuntime,
    toRuntime,
    currentImage,
    javaImage: getContainerHostProfile(ctx.db)?.javaImage,
    mcVersion: newEnvMap.VERSION,
    loaderKind: targetLoader.kind,
    override: newEnvMap[SERVER_JAVA_OVERRIDE_ENV_KEY],
  });
  if (targetImage.changed) {
    ctx.log(
      "info",
      `server image: ${currentImage} → ${targetImage.image} (${targetImage.reason})`,
    );
    let present = false;
    try {
      present = await ctx.docker.imageExists(targetImage.image);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("warn", `could not check image presence: ${msg}; will pull`);
    }
    if (!present) {
      ctx.phase("pulling-image", 0.15);
      try {
        await ctx.docker.pull(targetImage.image);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `failed to pull server image ${targetImage.image}: ${msg}; container left running`,
        );
      }
      const pulled = await ctx.docker
        .imageExists(targetImage.image)
        .catch(() => false);
      if (!pulled) {
        throw new Error(
          `server image ${targetImage.image} still unavailable after pull; container left running`,
        );
      }
    }
  }

  // No-op gate: if the desired container env already matches the running
  // container and no image swap is needed, skip the destructive recreate. An
  // edit that resolves to the current state (or re-applying the active loadout
  // when already in sync) must not disconnect players. `force`/`bypassLoadout`
  // opt out — a snapshot restore has to reload world files even on an identical
  // config. BEACON_* pseudo-keys are stripped from both sides (they never reach
  // the container; their effect is captured by `targetImage.changed`).
  const desiredContainerEnv = envArrayToMap(
    newEnv.filter((entry) => !isBeaconInternalEnvKey(envEntryKey(entry))),
  );
  const liveContainerEnv = envArrayToMap(
    oldEnv.filter((entry) => !isBeaconInternalEnvKey(envEntryKey(entry))),
  );
  const hostConfigNeedsRecreate = needsHostConfigRecreate(oldRaw, newEnv);
  // Mod config is declared state the env comparison above is blind to: it lives
  // in the mods' own files, not the container env. A modConfig-only change still
  // has to rewrite those files (in the stopped window below) AND restart so the
  // mod re-reads them — so a difference vs the last-applied loadout makes this a
  // real recreate, not a no-op, even when the env matches exactly.
  const modConfigChanged = !modConfigEqual(
    modConfigForApply ?? [],
    getAppliedLoadout(ctx.db)?.modConfig ?? [],
  );
  // A reconcile (self-heal) exists to undo an out-of-band revert, and a compose
  // recreate that reverted the container also dropped the `sh.beacon.managed`
  // label — the very signal the CLI reads to stop reverting it. The label can
  // only be re-stamped by recreating (Docker labels are immutable post-create),
  // so a revert whose comparable env happens to equal the applied state (e.g.
  // an image-only loadout pinned via BEACON_JAVA_VERSION, a modConfig-only
  // loadout, or one matching the .env seed) must NOT no-op here: that would
  // leave the container unlabeled and the next plain `up` would revert it
  // again. (An image revert already trips `targetImage.changed`; this covers
  // the env-and-image-match-but-label-missing case.) Scoped to the reconcile
  // path so operator edits/activations keep their existing no-op behavior.
  const labelNeedsRestamp =
    Boolean(args.reconcileToAppliedEnv) &&
    !isBeaconManagedContainer(
      oldRaw.Config?.Labels as Record<string, string> | undefined,
    );
  if (
    !args.force &&
    !args.bypassLoadout &&
    !materializing &&
    !targetImage.changed &&
    shallowEqualEnv(desiredContainerEnv, liveContainerEnv) &&
    !hostConfigNeedsRecreate &&
    !modConfigChanged &&
    !labelNeedsRestamp
  ) {
    ctx.log(
      "info",
      "desired env already matches the running container; no recreate needed",
    );
    // Still commit the desired state (loadout write-through, active pointer,
    // managed-env cache) so the declared state is recorded even when the
    // container needs no change. Operations run serially, so this write window
    // is safe — same as the post-boot commit below.
    commitDesiredState(ctx, {
      loadoutToPersist,
      pointerToSet,
      mergedManaged,
      bootedWorld: {
        name: targetWorldName,
        version: await resolveBootedWorldVersion(
          targetWorldName,
          (newEnvMap.VERSION ?? "").trim(),
        ),
      },
      // A reconcile re-applies what was already applied, so the snapshot
      // already describes this state. Rewriting it from the (possibly
      // edited-but-unapplied) active loadout would falsely mark those edits
      // as applied — keep it untouched.
      snapshotApplied: !args.bypassLoadout && !args.reconcileToAppliedEnv,
    });
    return {
      containerId: oldRaw.Id,
      image: currentImage,
      skipped: true,
      managedEnv: mergedManaged,
    };
  }

  // Phase 2: stop old container. Nothing to stop when materializing.
  if (!materializing) {
    ctx.phase("stopping", 0.2);
    await ctx.docker.stop(containerName, { timeoutSec: STOP_GRACE_SEC });
    const stoppedInspect = await ctx.docker.waitForStopped(containerName, {
      timeoutMs: STOP_TIMEOUT_MS,
    });
    if (stoppedInspect.running) {
      throw new Error("container did not stop within grace; aborting recreate");
    }
  }

  // The server is down and hasn't re-read its config. itzg: write vanilla
  // defaults back for properties whose managing env key left the declared set
  // (the entrypoint writes the rest from env on boot). Pumpkin reads no env, so
  // its whole config is written here.
  if (toRuntime === "pumpkin") {
    const written = await writePumpkinConfig(dataDir, newEnvMap);
    ctx.log("info", `wrote server config: ${written}`);
  } else {
    await resetAbandonedProperties(ctx, previousPropertiesLedger, mergedManaged);
  }

  // Reconcile managed mod config while the server is stopped: the built-in
  // feature specs (Simple Voice Chat's networking keys) for mods in the
  // declared set, plus the active loadout's operator-authored config. Each file
  // is merged into whatever the mod wrote, so operator tuning survives. No-op
  // when nothing applies (vanilla, or no managed/authored config).
  const writtenConfigs = await writeModConfigFiles({
    dataDir: process.env.DATA_DIR ?? "/mc-data",
    env: newEnvMap,
    modConfig: modConfigForApply,
    publicHost: process.env.MC_PUBLIC_HOST,
    publicPort: Number(process.env.MC_VOICE_HOST_PORT ?? "") || null,
  });
  for (const path of writtenConfigs) {
    ctx.log("info", `wrote mod config: ${path}`);
  }

  // Reconcile Beacon's network-hardening profile into paper-global.yml (Paper
  // family only). Same stopped-window contract as the mod config above. The
  // file write isn't rolled back if the boot later fails (the old container
  // re-reads it too), so record the applied state here — this is what makes the
  // security posture report reality instead of just the desired flag.
  const hardeningEnabled = isNetworkHardeningEnabled(ctx.db);
  const writtenPaper = await writePaperHardeningConfig({
    dataDir: process.env.DATA_DIR ?? "/mc-data",
    env: newEnvMap,
    enabled: hardeningEnabled,
    log: ctx.log,
  });
  if (writtenPaper) {
    ctx.log("info", `wrote network hardening config: ${writtenPaper}`);
  }
  if (loaderUsesPaperGlobalConfig(newEnvMap)) {
    setNetworkHardeningApplied(ctx.db, hardeningEnabled);
  }

  // Strip any in-world symlinks the target world carries (MC 26.x won't load a
  // world with symlinks) in the stopped window, before the boot. The self-heal
  // below is the backstop if a link slips past.
  await sanitizeWorldForBoot(dataDir, targetWorldName, ctx.log);

  // Phase 3: rename old container out of the way (materializing: none).
  const oldRenamed = `${containerName}-pre-recreate-${Date.now()}`;
  if (!materializing) {
    ctx.phase("removing", 0.4);
    await ctx.docker.rename(containerName, oldRenamed);
    ctx.log("info", `renamed old container → '${oldRenamed}'`);
  }

  // Restore the previous container after a post-rename failure: tear
  // down whatever holds the canonical name (a broken new container, if
  // create got that far), rename the old back, and start it. Each step
  // is independently caught so a partial failure still attempts the
  // rest. Best-effort: if rollback itself can't finish, the operation
  // still fails and the renamed old container is named in the error.
  const rollbackToOld = async (why: string): Promise<void> => {
    if (materializing) {
      // There is no previous container to restore — remove the broken new
      // one so the next attempt starts clean.
      ctx.log(
        "warn",
        `materialization failed (${why}); removing the new container, nothing to roll back to`,
      );
      await ctx.docker.remove(containerName, { force: true }).catch(() => {});
      return;
    }
    ctx.log("warn", `rolling back to the previous container (${why})`);
    await ctx.docker.remove(containerName, { force: true }).catch(() => {});
    try {
      await ctx.docker.rename(oldRenamed, containerName);
      await ctx.docker.start(containerName);
      invalidateLiveContainerEnvCache();
      ctx.log("info", "rollback: previous container restored and started");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log(
        "error",
        `rollback failed: ${msg}: previous container is '${oldRenamed}'`,
      );
    }
  };

  // Tail the boot log on a failed attempt; degrade to a note so a logs error
  // never masks the real failure.
  const tailOrNote = (): Promise<string> =>
    ctx.docker
      .tailLogs(containerName, { lines: 50 })
      .catch((err) =>
        err instanceof Error ? `<no logs: ${err.message}>` : "<no logs>",
      );

  // A known-fatal boot signature (the server told us it needs a newer Java)
  // lets the healthcheck wait bail in seconds instead of riding out the whole
  // timeout while the container crash-loops. The self-heal below acts on it.
  const fatalLogScan = (tail: string): string | null => {
    const required = detectRequiredJavaFromLog(tail);
    return required === null
      ? null
      : `boot aborted early: Minecraft needs Java ${required}`;
  };

  type AttemptOutcome =
    | { ok: true; after: ContainerInspect }
    | {
        ok: false;
        // True once the container owns the canonical name (a boot-stage
        // failure): the public error then notes the rollback. create/start
        // failures predate that and keep their terser, suffix-less message.
        booted: boolean;
        logMsg: string;
        publicMsg: string;
        why: string;
        tail: string;
      };

  // One create → start → healthcheck → ping attempt on `image`. Never rolls
  // back itself: returns a structured outcome so the caller can self-heal once
  // before deciding to restore the previous container.
  const attemptBoot = async (image: string): Promise<AttemptOutcome> => {
    ctx.phase("creating", 0.5);
    const createPayload = applyRuntimeShape(
      buildRecreatePayload(oldRaw, newEnv, image),
      fromRuntime,
      toRuntime,
    );
    // Match the always-mapped compose UDP ports (voice chat, Bedrock) on the
    // container itself. A beacon created before a compose port existed reuses
    // its old HostConfig (or an older host profile), so without this it could
    // enable the feature and open ufw yet still have no host binding — players
    // would never connect until a manual recreate.
    ensureUdpPortBinding(
      createPayload,
      SIMPLE_VOICE_CHAT_PORT,
      readHostPort(process.env.MC_VOICE_HOST_PORT, SIMPLE_VOICE_CHAT_PORT),
    );
    ensureUdpPortBinding(
      createPayload,
      BEDROCK_PORT,
      readHostPort(process.env.MC_BEDROCK_HOST_PORT, BEDROCK_PORT),
    );
    let newId: string;
    try {
      newId = await ctx.docker.create(containerName, createPayload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        booted: false,
        logMsg: `create failed: ${msg}`,
        publicMsg: `container create failed: ${msg}`,
        why: "create failed",
        tail: "",
      };
    }
    ctx.log("info", `created new container id=${newId.slice(0, 12)}`);

    ctx.phase("waiting-healthcheck", 0.6);
    try {
      await ctx.docker.start(containerName);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        booted: false,
        logMsg: `start failed on new container: ${msg}`,
        publicMsg: `container start failed: ${msg}`,
        why: "start failed",
        tail: "",
      };
    }
    // The server answering from here on is the new container: drop the cached
    // live env so the verify below reaches it over its own runtime's protocol.
    invalidateLiveContainerEnvCache();

    // Stream the booting container's logs into the operation log across the
    // healthcheck wait and the server verify, so the activity page shows real
    // boot progress instead of a frozen `→ waiting-healthcheck`.
    return await withBootLogStream(ctx, containerName, async () => {
      let after: ContainerInspect;
      try {
        after = await ctx.docker.waitForHealthy(containerName, {
          timeoutMs: HEALTHCHECK_TIMEOUT_MS,
          fatalLogScan,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          booted: true,
          logMsg: `new container did not become healthy: ${msg}`,
          publicMsg: `recreated container did not become healthy: ${msg}`,
          why: "healthcheck failed",
          tail: await tailOrNote(),
        };
      }
      if (!after.running && after.state === "exited") {
        return {
          ok: false,
          booted: true,
          logMsg: `new container exited (code=${after.exitCode})`,
          publicMsg: `recreated container exited (code=${after.exitCode})`,
          why: `new container exited (code=${after.exitCode})`,
          tail: await tailOrNote(),
        };
      }
      if (after.health === "unhealthy") {
        return {
          ok: false,
          booted: true,
          logMsg: "new container unhealthy",
          publicMsg: "recreated container unhealthy",
          why: "new container unhealthy",
          tail: await tailOrNote(),
        };
      }

      try {
        await verifyServerResponding(ctx);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          booted: true,
          logMsg: `new container never answered the server ping: ${msg}`,
          publicMsg: `recreated server never answered: ${msg}`,
          why: "server verification failed",
          tail: await tailOrNote(),
        };
      }
      return { ok: true, after };
    });
  };

  // Phases 4–6: create, boot, and verify the new container. itzg picks the JRE
  // from the image tag, and requiredJavaMajor()'s table is closed above the
  // verified band, so a forward Minecraft release can land on a too-old JRE and
  // refuse to boot. When the boot log says exactly that, self-heal once: rewrite
  // the image to the Java major the server demands and retry, before giving up
  // and rolling back. The previous container stays parked under oldRenamed the
  // whole time, so a failed retry still restores it cleanly. Any boot failure
  // that owns the canonical name must roll back, or a restart-looping server can
  // strand the known-good container under its temporary pre-recreate name.
  // Self-heal fills the gap the version→Java derivation leaves open; it must
  // NOT override an operator's explicit BEACON_JAVA_VERSION pin — the documented
  // escape hatch, including a full custom-registry image whose javaNN tag we
  // can't assume has a sibling (rewriting it could chase a tag that doesn't
  // exist). With a pin set, let the boot failure surface as-is (the tail already
  // names the required Java) rather than second-guessing the operator.
  const hasJavaOverride =
    (newEnvMap[SERVER_JAVA_OVERRIDE_ENV_KEY] ?? "").trim() !== "";
  // The image the most recent attempt ran. A Java self-heal switches it, and
  // any later retry (the symlink self-heal) must reuse it rather than the
  // original — else a boot that needs BOTH heals would re-run the too-old image.
  let bootImage = targetImage.image;
  // Apply the pending policy immediately before boot and pin the coordinator
  // to it until Docker inspect observes the new mode. Its live-env cache can
  // still contain the old container for 30s; without this lease that stale
  // tick could undo the marker while health/server verification is in progress.
  const smartSleepPolicy = stageSmartSleepPolicy(newEnvMap, dataDir);
  let outcome: AttemptOutcome;
  try {
    outcome = await attemptBoot(bootImage);
  } catch (error) {
    smartSleepPolicy.cancel(liveEnv);
    throw error;
  }
  if (!outcome.ok && outcome.booted && !hasJavaOverride) {
    const heal = planJavaSelfHeal(outcome.tail, targetImage.image);
    if (heal) {
      ctx.log(
        "warn",
        `boot failed (${outcome.why}); ${heal.reason} — self-healing to ${heal.image} and retrying once`,
      );
      // Free the canonical name (tear down the failed attempt), then make sure
      // the healed image is local before recreating. The previous container is
      // still parked, so a pull failure here just falls through to rollback.
      await ctx.docker.remove(containerName, { force: true }).catch(() => {});
      let healReady = true;
      try {
        if (!(await ctx.docker.imageExists(heal.image))) {
          ctx.phase("pulling-image", 0.55);
          await ctx.docker.pull(heal.image);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log("error", `self-heal could not obtain ${heal.image}: ${msg}`);
        healReady = false;
      }
      if (healReady) {
        bootImage = heal.image;
        const healed = await attemptBoot(bootImage);
        if (healed.ok) {
          ctx.log(
            "info",
            `self-heal succeeded: now running ${heal.image} (Java ${heal.major})`,
          );
        }
        outcome = healed;
      }
    }
  }

  // Symlink self-heal: the pre-boot sanitise should have handled this, so it
  // fires only if a link slipped in by another route. Strip the world's symlinks
  // and retry once; the previous container stays parked, so a failed retry still
  // rolls back cleanly.
  if (!outcome.ok && outcome.booted) {
    const forbidden = detectForbiddenSymlinkFromLog(outcome.tail);
    if (forbidden && isValidWorldName(targetWorldName)) {
      ctx.log(
        "warn",
        `boot failed: world '${targetWorldName}' contains symlinks Minecraft refuses to load${
          forbidden.entries.length > 0 ? ` (${forbidden.entries.join("; ")})` : ""
        } — sanitising the world and retrying once`,
      );
      await ctx.docker.remove(containerName, { force: true }).catch(() => {});
      try {
        const report = await sanitizeWorldSymlinks(
          worldScanRoots(dataDir, targetWorldName),
          ctx.log,
        );
        if (report.entries.length === 0) {
          ctx.log(
            "warn",
            "no symlinks found to sanitise; the boot failure may have another cause",
          );
        }
        outcome = await attemptBoot(bootImage);
        if (outcome.ok) {
          ctx.log(
            "info",
            `symlink self-heal succeeded: world '${targetWorldName}' now boots`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log("error", `symlink self-heal failed: ${msg}`);
      }
    }
  }

  if (!outcome.ok) {
    ctx.log(
      "error",
      outcome.tail
        ? `${outcome.logMsg}. last 50 lines:\n${outcome.tail}`
        : outcome.logMsg,
    );
    await rollbackToOld(outcome.why);
    smartSleepPolicy.cancel(liveEnv);
    // Turn the opaque ping/healthcheck error into an actionable one when the
    // boot log proves the world carries symlinks Minecraft won't load.
    const forbidden = outcome.tail
      ? detectForbiddenSymlinkFromLog(outcome.tail)
      : null;
    const publicMsg = forbidden
      ? `world '${targetWorldName}' can't be loaded: it contains symlinks Minecraft 26+ refuses` +
        `${forbidden.entries.length > 0 ? ` (${forbidden.entries.join("; ")})` : ""}. ` +
        "Beacon tried to sanitise them automatically but the world still failed to load"
      : outcome.publicMsg;
    throw new Error(
      outcome.booted ? `${publicMsg}; rolled back to the previous container` : publicMsg,
    );
  }
  const after = outcome.after;

  // Commit the desired state now that the new container is verified healthy:
  // the active loadout's write-through (the edit), the active pointer (on an
  // activate), and the managed-env cache. Persisting earlier would strand a bad
  // value in the db even after a container rollback — the next recreate would
  // re-apply it (and re-boot the broken version).
  commitDesiredState(ctx, {
    loadoutToPersist,
    pointerToSet,
    mergedManaged,
    bootedWorld: {
      name: targetWorldName,
      version: await resolveBootedWorldVersion(
        targetWorldName,
        (newEnvMap.VERSION ?? "").trim(),
      ),
    },
    // See the no-op-skip commit above: a reconcile must not touch the applied
    // snapshot (it would mark un-applied edits as applied).
    snapshotApplied: !args.bypassLoadout && !args.reconcileToAppliedEnv,
  });
  if (ctx.onManagedEnvApplied) {
    try {
      await ctx.onManagedEnvApplied({
        previous: currentManaged,
        next: mergedManaged,
        incoming,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("warn", `managed-env post-apply hook failed: ${msg}`);
    }
  }

  // Only remove the old container once the new one is verified healthy.
  if (!materializing) {
    await ctx.docker.remove(oldRenamed, { force: true }).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("warn", `couldn't remove old container '${oldRenamed}': ${msg}`);
    });
    ctx.log("info", `removed old container '${oldRenamed}'`);
  }

  await reconcileAllowlistAfterBoot(ctx);

  return {
    containerId: after.id,
    image: after.image,
    health: after.health,
    startedAt: after.startedAt,
    managedEnv: mergedManaged,
  };
};

// Build a docker create payload from the old container's raw inspect.
// Keeps everything docker considers part of the container's identity
// (Image, Labels, Healthcheck, Volumes, Network attachments) but swaps
// the Env array.
//
// Docker create only attaches the first network from NetworkingConfig.
// For multi-network setups (compose with multiple networks attached)
// we'd need follow-up POST /networks/{id}/connect calls. For our
// single-network compose setup, the first-network path is enough; if
// that ever changes, expand here.
function buildRecreatePayload(
  raw: ContainerRawInspect,
  newEnv: string[],
  // The image the new container should run. The recreate handler resolves this
  // (deriving the JRE from version+loader, honouring an override); callers that
  // omit it keep the old container's image. Always set the explicit form from
  // the handler so a Java-runtime swap actually lands.
  image?: string,
): Record<string, unknown> {
  const networks = raw.NetworkSettings?.Networks ?? {};
  const networkEntries = Object.entries(networks);
  const networkingConfig =
    networkEntries.length > 0
      ? {
          EndpointsConfig: Object.fromEntries(
            networkEntries.map(([name, cfg]) => [
              name,
              { Aliases: cfg?.Aliases ?? undefined },
            ]),
          ),
        }
      : undefined;

  // Docker's create body uses the same Config keys as inspect, but they
  // are nested differently. We pass the whole Config back; docker
  // ignores fields it doesn't recognise.
  //
  // Strip Beacon-internal pseudo-keys (BEACON_*): they ride the managed-env
  // layer (persistence, loadouts, the settings form) but aren't real itzg env
  // — e.g. BEACON_JAVA_VERSION is consumed to pick the image, not passed to
  // the container. This is the single chokepoint where managed env becomes
  // container env, so the strip lives here.
  const containerEnv = newEnv.filter(
    (entry) => !isBeaconInternalEnvKey(envEntryKey(entry)),
  );
  // Mark the container Beacon-managed (compose labels are carried forward so
  // compose keeps tracking it). From here on its env/image are reconciled by
  // recreate, not the compose spec — the CLI reads this label to keep
  // `docker compose up` from recreating it back to .env values (which would
  // silently revert the applied loadout).
  const labels = {
    ...((raw.Config?.Labels as Record<string, string> | undefined) ?? {}),
    [BEACON_MANAGED_CONTAINER_LABEL]: "true",
  };
  return {
    ...raw.Config,
    Labels: labels,
    Env: containerEnv,
    Image: image ?? raw.Config?.Image ?? raw.Image,
    HostConfig: reconcileMinecraftHostConfig(raw.HostConfig, containerEnv),
    NetworkingConfig: networkingConfig,
  };
}

// Ensure the create payload exposes + binds a UDP port that compose always
// maps (Simple Voice Chat, Bedrock). Idempotent: a binding already present (a
// fresh container Compose mapped, or a custom one the operator set) is left
// untouched, so this only ever ADDS the port to a container that lacked it.
// `hostPort` is the host side of the map (MC_VOICE_HOST_PORT,
// MC_BEDROCK_HOST_PORT).
export function ensureUdpPortBinding(
  payload: Record<string, unknown>,
  containerPort: number,
  hostPort: number,
): void {
  const key = `${containerPort}/udp`;

  const exposed = {
    ...((payload.ExposedPorts as Record<string, unknown> | undefined) ?? {}),
  };
  if (!(key in exposed)) exposed[key] = {};
  payload.ExposedPorts = exposed;

  const hostConfig = {
    ...((payload.HostConfig as Record<string, unknown> | undefined) ?? {}),
  };
  const bindings = {
    ...((hostConfig.PortBindings as Record<string, unknown> | undefined) ?? {}),
  };
  if (!(key in bindings)) {
    bindings[key] = [{ HostIp: "", HostPort: String(hostPort) }];
  }
  hostConfig.PortBindings = bindings;
  payload.HostConfig = hostConfig;
}

function readHostPort(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : fallback;
}

function needsHostConfigRecreate(
  raw: ContainerRawInspect,
  newEnv: string[],
): boolean {
  const expected = desiredMinecraftMemoryLimitBytes(newEnv);
  const current = numericHostConfigValue(raw.HostConfig, "Memory");
  if (expected != null && current != null && current > 0 && current !== expected) {
    return true;
  }
  // Opt-in CPU cap: a changed (positive) MC_CPU_LIMIT needs a recreate to take
  // effect, even when the container env is otherwise unchanged.
  const desiredCpu = desiredMinecraftCpuNanos();
  if (desiredCpu != null) {
    const currentCpu = numericHostConfigValue(raw.HostConfig, "NanoCpus") ?? 0;
    if (currentCpu !== desiredCpu) return true;
  }
  return false;
}

function reconcileMinecraftHostConfig(
  hostConfig: Record<string, unknown>,
  newEnv: string[],
): Record<string, unknown> {
  let next: Record<string, unknown> = hostConfig;

  // Memory: keep the container cap in lockstep with the declared heap, but
  // only when a limit already exists — never impose one on an unlimited box.
  const expected = desiredMinecraftMemoryLimitBytes(newEnv);
  const current = numericHostConfigValue(hostConfig, "Memory");
  if (expected != null && current != null && current > 0) {
    next = { ...next, Memory: expected };
    const memorySwap = numericHostConfigValue(hostConfig, "MemorySwap");
    if (memorySwap != null && memorySwap > 0 && memorySwap < expected) {
      next.MemorySwap = expected;
    }
    const reservation = numericHostConfigValue(hostConfig, "MemoryReservation");
    if (reservation != null && reservation > expected) {
      next.MemoryReservation = expected;
    }
  }

  // CPU: opt-in NanoCpus cap from MC_CPU_LIMIT (in cores). Only ever SETS a
  // positive cap — an unset/0 limit is left untouched, so the default path is
  // a pure no-op and existing installs are unaffected until an operator opts
  // in. Removing a cap entirely is a compose-side recreate (see docs).
  const desiredCpu = desiredMinecraftCpuNanos();
  if (desiredCpu != null) {
    const currentCpu = numericHostConfigValue(next, "NanoCpus") ?? 0;
    if (currentCpu !== desiredCpu) next = { ...next, NanoCpus: desiredCpu };
  }

  return next;
}

// Desired Minecraft container CPU quota in Docker NanoCpus (cores × 1e9), or
// null to leave it unmanaged. Read from the compose-provided MC_CPU_LIMIT (in
// whole/fractional cores); 0, unset, or garbage means "no Beacon-managed cap".
function desiredMinecraftCpuNanos(): number | null {
  const raw = (process.env.MC_CPU_LIMIT ?? "").trim();
  if (!raw) return null;
  const cpus = Number(raw);
  if (!Number.isFinite(cpus) || cpus <= 0) return null;
  return Math.round(cpus * 1e9);
}

function desiredMinecraftMemoryLimitBytes(newEnv: string[]): number | null {
  const heap = minecraftHeapForLimit(
    new Map(Object.entries(envArrayToMap(newEnv))),
  );
  const limitMiB = parseMemToMiB(minecraftMemoryLimit(heap));
  if (limitMiB == null) return null;
  return Math.ceil(limitMiB * 1024 * 1024);
}

function numericHostConfigValue(
  hostConfig: Record<string, unknown>,
  key: string,
): number | null {
  const value = hostConfig[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Re-exported so external callers (e.g. tests, future "preview env" UI)
// can construct create payloads without re-implementing the merge logic.
export const recreatePayload = buildRecreatePayload;

export const lifecycleStartHandler: OperationHandler = async (ctx) => {
  const containerName = MINECRAFT_CONTAINER;

  let before;
  try {
    before = await ctx.docker.inspect(containerName);
    ctx.log(
      "info",
      `starting '${before.name}' (image ${before.image}); running=${before.running}`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.log("warn", `pre-start inspect failed: ${message}`);
  }

  // Strip the active world's in-world symlinks before booting (MC 26.x won't
  // load a world with symlinks). The recreate chokepoint covers world switches;
  // this covers a plain start of an already-pointed-at foreign world.
  const activeWorld = resolveActiveWorldName({
    ...(await getLiveContainerEnv()),
    ...getManagedEnv(ctx.db),
  });
  await sanitizeWorldForBoot(process.env.DATA_DIR ?? "/mc-data", activeWorld, ctx.log);

  // Turn a symlink boot failure into an actionable error instead of an opaque
  // "exited"/"unhealthy" (the pre-start sanitise should prevent it).
  const startFailure = (baseMsg: string, tail: string): Error => {
    const forbidden = detectForbiddenSymlinkFromLog(tail);
    if (!forbidden) return new Error(baseMsg);
    return new Error(
      `world '${activeWorld}' can't be loaded: it contains symlinks Minecraft 26+ refuses` +
        `${forbidden.entries.length > 0 ? ` (${forbidden.entries.join("; ")})` : ""}`,
    );
  };

  ctx.phase("starting", 0.2);
  await ctx.docker.start(containerName);

  ctx.phase("waiting-healthcheck", 0.5);
  const after = await withBootLogStream(ctx, containerName, () =>
    ctx.docker.waitForHealthy(containerName, {
      timeoutMs: HEALTHCHECK_TIMEOUT_MS,
    }),
  );

  if (!after.running && after.state === "exited") {
    const tail = await ctx.docker
      .tailLogs(containerName, { lines: 50 })
      .catch((err) =>
        err instanceof Error ? `<no logs: ${err.message}>` : "<no logs>",
      );
    ctx.log(
      "error",
      `container exited during start (code=${after.exitCode}). last 50 lines:\n${tail}`,
    );
    throw startFailure(`container exited during start (code=${after.exitCode})`, tail);
  }
  if (after.health === "unhealthy") {
    const tail = await ctx.docker
      .tailLogs(containerName, { lines: 50 })
      .catch((err) =>
        err instanceof Error ? `<no logs: ${err.message}>` : "<no logs>",
      );
    ctx.log(
      "error",
      `container reported unhealthy. last 50 lines:\n${tail}`,
    );
    throw startFailure("container unhealthy after start", tail);
  }

  await verifyServerResponding(ctx);

  await reconcileAllowlistAfterBoot(ctx);

  return {
    containerId: after.id,
    image: after.image,
    health: after.health,
    startedAt: after.startedAt,
  };
};

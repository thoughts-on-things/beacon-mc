import { existsSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { runMigrations } from "./db/migrate.js";
import { createDb } from "./db/client.js";
import { bearerAuth } from "./middleware/bearer.js";
import { buildRegistry, buildRpcRouter } from "./router.js";
import {
  applyMapConfig,
  startMapSupervisor,
} from "./lib/map-supervisor.js";
import { getMapConfig } from "@beacon/shared/map-config-service";
import { resolveWorldPlayerDataDir } from "./lib/worlds-fs.js";
import { startChatIngestor } from "./lib/chat-ingest.js";
import { buildGameCommandRouter } from "./lib/game-commands/index.js";
import { startAdvancementIngestor } from "./lib/advancement-ingest.js";
import { startStatsIngestor } from "./lib/stats-ingest.js";
import { startSummaryScheduler } from "./lib/summary-scheduler.js";
import { queryMinecraftStatus } from "./lib/minecraft-status.js";
import { getServerPresence } from "./lib/presence.js";
import { getWorldPulse } from "./lib/world-pulse.js";
import { serverHost } from "./lib/server-host/index.js";
import {
  OperationsExecutor,
  lifecycleRecreateHandler,
  lifecycleRestartHandler,
  lifecycleStartHandler,
  lifecycleStopHandler,
  runWarningPhase,
} from "./lib/operations-executor.js";
import { setExecutor } from "./lib/operations-executor-singleton.js";
import {
  defaultBackupArchiver,
  makeBackupCreateHandler,
  makeOffsiteSyncHandler,
  makeTarCapturer,
} from "./lib/backup.js";
import { makeSnapshotRestoreHandler } from "./lib/snapshot-restore.js";
import { openWorldExport, WorldExportError } from "./lib/world-export.js";
import { resolveCaller } from "./lib/authz.js";
import { writeAudit } from "./lib/audit.js";
import { captureServerConfig } from "./lib/snapshot-config.js";
import { Restic } from "./lib/restic.js";
import {
  makeResticForgetter,
  makeResticConfigRepairer,
  makeResticRemoteCopier,
  makeResticRemoteForgetter,
  makeWorldCapturer,
  remoteResticRepo,
  resolveRepoById,
  setResticConfigRepairer,
  setResticForgetter,
} from "./lib/backup-engine.js";
import { getBackupEngineConfig } from "@beacon/shared/backup-engine-service";
import {
  effectiveExcludePatterns,
  getBackupCaptureConfig,
} from "@beacon/shared/backup-capture-service";
import { s3UploadBackup } from "./lib/s3-storage.js";
import { startBackupScheduler } from "./lib/backup-scheduler.js";
import { startMetricsSampler } from "./lib/metrics-sampler.js";
import { startBeaconPublisher } from "./lib/beacon-publisher.js";
import { startChatAnnouncer } from "./lib/chat-announcer.js";
import {
  setAllowlistReconciler,
  startAllowlistReconciler,
} from "./lib/allowlist-reconciler.js";
import {
  setOpReconciler,
  startOpReconciler,
} from "./lib/op-reconciler.js";
import { startServerConfigReconciler } from "./lib/server-config-reconciler.js";
import { startSmartSleepCoordinator } from "./lib/smart-sleep.js";
import { startConsoleTailer } from "./lib/console-tail.js";
import {
  getBackupRemote,
  getBackupRemotes,
} from "@beacon/shared/backup-remotes-service";
import {
  getBackupAnnounce,
  getBackupSchedule,
  retentionPolicyFromSchedule,
} from "@beacon/shared/backup-policy-service";
import {
  envOverridesForStagedWorld,
  getStagedWorld,
  markWorldGenerated,
  resolveActiveWorldName,
} from "@beacon/shared/worlds-service";
import { migrateSettingsData } from "@beacon/shared/settings-data-migration";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { getActiveLoadoutId, getLoadout } from "@beacon/shared/loadouts-service";
import {
  parseServerModsSelection,
  serializeServerModsEnv,
} from "@beacon/shared/server-mods-service";
import { closeServerConnection, gameServer } from "./lib/server/index.js";
import {
  adminExists,
  provisionAdminClaim,
} from "@beacon/shared/admin-claim-service";
import type { SnapshotTrigger } from "@beacon/shared/snapshot-manifest";
import { requireEnv } from "@beacon/shared/util";
import { getLiveContainerEnv } from "./lib/live-container-env.js";
import { changesMinecraftVersion } from "./lib/recreate-snapshot.js";
import { proxyVantageArtifact } from "./lib/vantage-proxy.js";
import { bindCustomModsDb } from "./lib/custom-mod-provider.js";

const dbPath = process.env.DB_PATH ?? "/data/db.sqlite";
const port = Number(process.env.PORT ?? 8080);
const adminToken = requireEnv("ADMIN_RPC_TOKEN");

runMigrations(dbPath);

const db = createDb(dbPath);
// The `custom` mod provider reads its library through this binding.
bindCustomModsDb(db);

// Move data older Beacon versions kept in schemaless settings JSON into the
// real tables (loadouts, worlds). Versioned + idempotent; runs before any
// RPC handler or the executor can read the affected state.
{
  const migration = migrateSettingsData(db);
  for (const note of migration.notes) {
    console.log(`[data-migration] ${note}`);
  }
}
const registry = buildRegistry();

// Boot the operations executor BEFORE any RPC handler can reach it.
// Recover first so orphaned `running` rows from a prior process are
// marked failed; otherwise a crashed restart could block all future
// restarts forever.
const mcDataDir = process.env.DATA_DIR ?? "/mc-data";
const backupsDir = process.env.BACKUPS_DIR ?? "/backups";
// World-storage engine. restic (dedup + incremental + encrypted) when the
// vendored binary is healthy and the admin hasn't pinned tar; the capturer
// falls back to tar transparently when restic is unavailable.
const restic = new Restic();
const worldCapturer = makeWorldCapturer({
  db,
  backupsDir,
  restic,
  tarCapturer: makeTarCapturer(defaultBackupArchiver),
});
// Reclaims repo space for pruned/deleted restic snapshots. Shared by the
// create handler (retention) and the delete verb (via the singleton).
const forgetResticWorlds = makeResticForgetter({ db, backupsDir, restic });
setResticForgetter(forgetResticWorlds);
setResticConfigRepairer(makeResticConfigRepairer({ db, backupsDir, restic }));
const backupCreateHandler = makeBackupCreateHandler({
  dataDir: mcDataDir,
  backupsDir,
  worldCapturer,
  control: gameServer().control,
  listRemotes: () => getBackupRemotes(db),
  uploadRemote: s3UploadBackup,
  forgetResticWorlds,
  copyResticToRemotes: makeResticRemoteCopier({
    db,
    backupsDir,
    restic,
    listRemotes: () => getBackupRemotes(db),
  }),
  getExcludes: () => effectiveExcludePatterns(getBackupCaptureConfig(db)),
  getRetentionPolicy: () => retentionPolicyFromSchedule(getBackupSchedule(db)),
  getAnnounce: () => getBackupAnnounce(db),
  captureServerConfig: () => captureServerConfig(db),
});
// Decoupled offsite copy: mirrors the latest restore point to enabled remotes
// on its own slower clock, then prunes each remote to the shared retention
// policy so an offsite bucket stays as lean as the local repo.
const offsiteSyncHandler = makeOffsiteSyncHandler({
  backupsDir,
  listRemotes: () => getBackupRemotes(db),
  copyResticToRemotes: makeResticRemoteCopier({
    db,
    backupsDir,
    restic,
    listRemotes: () => getBackupRemotes(db),
  }),
  uploadRemote: s3UploadBackup,
  forgetRemotes: makeResticRemoteForgetter({
    db,
    backupsDir,
    restic,
    listRemotes: () => getBackupRemotes(db),
  }),
  getRetentionPolicy: () => retentionPolicyFromSchedule(getBackupSchedule(db)),
});
// Restore: "switch to this snapshot". Reuses the snapshot-create
// handler for the pre-restore safety snapshot. For restic-engine snapshots,
// `resticMaterialize` restores the captured bytes into a staging dir on the
// data filesystem; the handler then renames them over the live world.
const snapshotRestoreHandler = makeSnapshotRestoreHandler({
  dataDir: mcDataDir,
  backupsDir,
  backupCreateHandler,
  resticMaterialize: async ({
    beaconId,
    resticSnapshotId,
    repoId,
    sourceRemoteId,
    stagingDir,
  }) => {
    const config = getBackupEngineConfig(db);
    let repo;
    let snapshotId = resticSnapshotId;
    if (sourceRemoteId) {
      // Disaster recovery: pull from a remote repo. `restic copy` re-IDs
      // snapshots, so resolve by the beacon tag, not the local id.
      const remote = getBackupRemote(db, sourceRemoteId);
      if (!remote) throw new Error(`unknown backup remote: ${sourceRemoteId}`);
      // The repo password comes from the local engine config: an own-bucket
      // offsite copy shares it, and a fresh-host DR has already adopted it via
      // setRecoveredEngine. Never carried in the operation args (would leak).
      repo = remoteResticRepo(remote, config.repoPassword, config.encrypted);
      const remoteId = await restic.findSnapshotIdByBeaconId(repo, beaconId);
      if (!remoteId) {
        throw new Error(
          "couldn't find this snapshot in the remote repository (it may not have finished copying offsite)",
        );
      }
      snapshotId = remoteId;
    } else {
      repo = resolveRepoById(repoId, backupsDir, config);
      if (!repo) throw new Error(`unknown backup repo: ${repoId}`);
    }
    await restic.restore(repo, { snapshotId, targetDir: stagingDir });
    // restic recreates the captured absolute paths beneath the target, so the
    // materialized world sits at <stagingDir><absolute dataDir>.
    return join(stagingDir, mcDataDir);
  },
});

function mapManagedEnvRefreshReason(
  previous: Record<string, string>,
  next: Record<string, string>,
): string | null {
  const previousWorld = resolveActiveWorldName(previous);
  const nextWorld = resolveActiveWorldName(next);
  if (previousWorld !== nextWorld) {
    return `active world changed from '${previousWorld}' to '${nextWorld}'`;
  }
  for (const key of ["VERSION", "TYPE"]) {
    if ((previous[key] ?? "") !== (next[key] ?? "")) {
      return `${key} changed`;
    }
  }
  return null;
}

const executor = new OperationsExecutor(db, {
  host: serverHost(),
  server: gameServer().control,
  onManagedEnvApplied: async (ctx, event) => {
    const reason = mapManagedEnvRefreshReason(event.previous, event.next);
    if (!reason) return;
    ctx.log("info", `refreshing Vantage renderer: ${reason}`);
    try {
      const { reloaded } = await applyMapConfig(ctx.db);
      ctx.log(
        reloaded ? "info" : "warn",
        reloaded
          ? "Vantage renderer reloaded for the active world"
          : "Vantage renderer is not active yet; it will retry when the world is available",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("warn", `could not refresh Vantage renderer: ${msg}`);
    }
  },
  handlers: {
    "lifecycle.restart": lifecycleRestartHandler,
    "lifecycle.stop": lifecycleStopHandler,
    "lifecycle.start": lifecycleStartHandler,
    "lifecycle.recreate": async (ctx) => {
      const args = (ctx.args ?? {}) as {
        envOverrides?: Record<string, string>;
        delaySeconds?: number;
        warningMessage?: string;
        /** Set by verbs whose change adds or removes a plugin or mod. */
        snapshotTrigger?: SnapshotTrigger;
        reconcileToAppliedEnv?: boolean;
      };
      // The self-heal path goes back to what was last applied, not to edits
      // still waiting in the loadout.
      const activeId = args.reconcileToAppliedEnv
        ? null
        : getActiveLoadoutId(ctx.db);
      const desiredEnv =
        (activeId ? getLoadout(ctx.db, activeId)?.env : null) ??
        getManagedEnv(ctx.db);
      const trigger = changesMinecraftVersion(
        (await getLiveContainerEnv()).VERSION,
        args.envOverrides?.VERSION || desiredEnv.VERSION,
      )
        ? "pre-version-change"
        : args.snapshotTrigger;
      // Before a first successful boot there's no world to lose, and changing
      // the version may be how the operator gets there.
      const world = `${mcDataDir}/${resolveActiveWorldName(getManagedEnv(ctx.db))}`;
      if (!trigger || !existsSync(world)) return lifecycleRecreateHandler(ctx);

      await runWarningPhase(ctx, args, "recreate");
      ctx.phase("backup", 0.02);
      ctx.log("info", "creating world snapshot before recreating the server");
      const backup = await backupCreateHandler({ ...ctx, args: { kind: "full", trigger } });
      // This op already warned, so the inner recreate must not wait again.
      const recreate = await lifecycleRecreateHandler({
        ...ctx,
        args: { ...args, delaySeconds: undefined, warningMessage: undefined },
      });
      return { backup, recreate };
    },
    "snapshot.create": backupCreateHandler,
    "snapshot.restore": snapshotRestoreHandler,
    "snapshot.offsiteSync": offsiteSyncHandler,
    "mods.apply": async (ctx) => {
      const args = (ctx.args ?? {}) as {
        envValue?: string;
        reason?: string | null;
        delaySeconds?: number;
        warningMessage?: string;
      };
      const envValue = (args.envValue ?? "").trim();
      await runWarningPhase(ctx, args, "server mod update");

      ctx.phase("backup", 0.02);
      ctx.log("info", "creating world snapshot before applying server mods");
      const backup = await backupCreateHandler({
        ...ctx,
        args: { kind: "full", trigger: "pre-mods-apply" },
      });

      ctx.phase("applying-mods", 0.35);
      // Split the selection string into its per-provider env buckets so
      // itzg gets MODRINTH_PROJECTS and CURSEFORGE_FILES separately (an
      // empty bucket clears the prior value).
      const envOverrides = serializeServerModsEnv(
        parseServerModsSelection(envValue),
      );
      ctx.log("info", `applying server mods: ${envValue || "(empty)"}`);
      const recreate = await lifecycleRecreateHandler({
        ...ctx,
        args: {
          reason: args.reason ?? "apply server mods",
          envOverrides,
        },
      });

      return {
        backup,
        recreate,
        serverMods: envValue,
      };
    },
    // Activate a different world: snapshot the live one first so the
    // switch is reversible, then recreate the container with LEVEL set
    // to the target. Staged worlds also push the world-generation env
    // (SEED/LEVEL_TYPE/HARDCORE/GENERATE_STRUCTURES/GENERATOR_SETTINGS) so
    // first-boot generation respects the create form. Live rules like
    // difficulty/gamemode are server-wide and stay untouched by a switch.
    "worlds.activate": async (ctx) => {
      const args = (ctx.args ?? {}) as {
        name?: string;
        reason?: string | null;
        delaySeconds?: number;
        warningMessage?: string;
      };
      const targetName = (args.name ?? "").trim();
      if (!targetName) {
        throw new Error("worlds.activate missing target world name");
      }

      await runWarningPhase(ctx, args, "world switch");

      ctx.phase("backup", 0.02);
      ctx.log(
        "info",
        `creating safety snapshot before activating world '${targetName}'`,
      );
      const backup = await backupCreateHandler({
        ...ctx,
        args: { kind: "full", trigger: "pre-worlds-activate" },
      });

      const staged = getStagedWorld(ctx.db, targetName);
      const overrides = staged
        ? envOverridesForStagedWorld(staged)
        : { LEVEL: targetName };

      ctx.phase("switching-world", 0.35);
      const summary = Object.entries(overrides)
        .map(([k, v]) => `${k}=${v || "(unset)"}`)
        .join(", ");
      ctx.log("info", `applying env overrides for new world: ${summary}`);
      const recreate = await lifecycleRecreateHandler({
        ...ctx,
        args: {
          reason: args.reason ?? `activate world ${targetName}`,
          envOverrides: overrides,
        },
      });

      // Once the new container is healthy, the generation params have been
      // consumed: flip the pending flag so a re-activate doesn't re-thread
      // the overlay. The params themselves stay on the world record — they
      // are durable facts (seed/type) the library keeps showing.
      if (staged) {
        markWorldGenerated(ctx.db, targetName);
      }

      return {
        backup,
        recreate,
        worldName: targetName,
      };
    },
    // Activate a saved loadout = switch the server's desired state to it
    // (docs/LOADOUTS_SOURCE_OF_TRUTH.md). One operation row covers backup +
    // recreate; the recreate derives the full env from this explicit loadout
    // and moves the active pointer to it on a healthy boot. A staged-world
    // overlay (SEED/LEVEL_TYPE/…) is layered when LEVEL points at a
    // not-yet-generated world, matching worlds.activate.
    "loadout.activate": async (ctx) => {
      const args = (ctx.args ?? {}) as {
        loadoutId?: string;
        loadoutName?: string;
        reason?: string | null;
        delaySeconds?: number;
        warningMessage?: string;
      };
      const loadoutId = (args.loadoutId ?? "").trim();
      if (!loadoutId) {
        throw new Error("loadout.activate missing loadoutId");
      }
      // Re-read at activation time: the loadout could have been edited between
      // enqueue and the worker picking it up. If it was deleted, fail cleanly
      // rather than activate a phantom — the pointer never moves to a ghost.
      const loadout = getLoadout(ctx.db, loadoutId);
      if (!loadout) {
        throw new Error(`loadout not found: ${loadoutId}`);
      }

      await runWarningPhase(ctx, args, `loadout '${loadout.name}'`);

      ctx.phase("backup", 0.02);
      ctx.log(
        "info",
        `creating safety snapshot before activating loadout '${loadout.name}'`,
      );
      const backup = await backupCreateHandler({
        ...ctx,
        args: { kind: "full", trigger: "pre-loadout-activate" },
      });

      // World-owned generation env (SEED/LEVEL_TYPE/HARDCORE/
      // GENERATE_STRUCTURES/GENERATOR_SETTINGS) for a staged (not-yet-
      // generated) target world. The loadout never carries these (the world
      // owns them); the recreate threads this overlay through to first boot.
      const staged = getStagedWorld(ctx.db, loadout.worldName);
      const overlay = staged ? envOverridesForStagedWorld(staged) : {};

      ctx.phase("applying-loadout", 0.35);
      // When the target LEVEL is a staged (not-yet-generated) world, the live
      // container's VERSION is irrelevant: the new container boots pointed at a
      // fresh world directory, so the downgrade safety check (which protects
      // existing world data from an older Paper/Forge) is a false positive.
      if (staged) {
        ctx.log(
          "info",
          `loadout targets staged world '${loadout.worldName}' (fresh generation); bypassing live-world version downgrade check`,
        );
      }
      const recreate = await lifecycleRecreateHandler({
        ...ctx,
        args: {
          reason: args.reason ?? `activate loadout ${loadout.name}`,
          // Derive the desired env from this loadout (recreate reads it) and
          // move the active pointer to it on success.
          activateLoadoutId: loadout.id,
          envOverrides: overlay,
          allowUnsafeVersionDowngrade: Boolean(staged),
        },
      });

      // Mark the generation params consumed once generation has run; the
      // record (seed/type) stays for the library. The active pointer was
      // moved inside the recreate.
      if (staged) {
        markWorldGenerated(ctx.db, loadout.worldName);
      }

      return {
        backup,
        recreate,
        loadoutId: loadout.id,
        loadoutName: loadout.name,
      };
    },
    "loader.switch": async (ctx) => {
      const args = (ctx.args ?? {}) as {
        fromLoaderId?: string;
        toLoaderId?: string;
        reason?: string | null;
        envOverrides?: Record<string, string>;
        delaySeconds?: number;
        warningMessage?: string;
        allowCrossFormatLoaderSwitch?: boolean;
      };
      ctx.log(
        "info",
        `switching server loader: ${args.fromLoaderId ?? "?"} → ${args.toLoaderId ?? "?"}`,
      );
      await runWarningPhase(ctx, args, "server loader switch");

      ctx.phase("backup", 0.02);
      ctx.log("info", "creating world snapshot before switching loader");
      const backup = await backupCreateHandler({
        ...ctx,
        args: { kind: "full", trigger: "pre-loader-switch" },
      });

      ctx.phase("switching-loader", 0.35);
      const seeded = args.envOverrides?.MODRINTH_PROJECTS;
      ctx.log(
        "info",
        `cleared the previous loader's mod set; seeded MODRINTH_PROJECTS=${seeded || "(empty)"}`,
      );
      // Inner recreate gets only reason + envOverrides: no delay/warning,
      // so its own warning phase is a no-op (this op already warned).
      const recreate = await lifecycleRecreateHandler({
        ...ctx,
        args: {
          reason: args.reason ?? "switch server loader",
          envOverrides: args.envOverrides ?? {},
          allowCrossFormatLoaderSwitch: args.allowCrossFormatLoaderSwitch,
        },
      });

      return {
        backup,
        recreate,
        fromLoaderId: args.fromLoaderId ?? null,
        toLoaderId: args.toLoaderId ?? null,
      };
    },
  },
});
const recovered = executor.recoverInterrupted();
if (recovered > 0) {
  console.log(`[ops] marked ${recovered} interrupted op(s) as failed`);
}
setExecutor(executor);

// On a host where the server lives inside admin-rpc (the all-in-one image),
// bring it up now; a Docker container runs on its own.
serverHost()
  .resume()
  .catch((err: unknown) => {
    console.error("[server-host] could not start the Minecraft server:", err);
  });

// First-deploy admin claim: when no admin exists, mint a one-shot token and
// print it to stdout so the CLI or operator can capture the URL. Only its
// hash is stored, so every restart before claim intentionally rotates the
// credential; otherwise a missed initial log line would strand the beacon.
if (!adminExists(db)) {
  const token = provisionAdminClaim(db);
  const publicUrl = (process.env.PUBLIC_APP_URL ?? "").trim().replace(/\/$/, "");
  const claimUrl = publicUrl
    ? `${publicUrl}/claim?token=${token}`
    : `/claim?token=${token}`;
  const border = "═".repeat(72);
  console.log(`\n${border}`);
  console.log("  ADMIN CLAIM LINK (one-time, save it now)");
  console.log(`  ${claimUrl}`);
  console.log("  Anyone with this URL can claim the admin account.");
  console.log(`${border}\n`);
}

const app = new Hono();
// Unauthenticated, and compose-network only (admin-rpc is never published to
// the host). `map.mode` is here for readiness probes: which of the two very
// different "the map is up" signals to look for — a live sidecar answering on
// its port, or a batch `manifest.json` on disk — is knowable only from the
// stored config, and a probe that guesses accepts a stale artifact from
// whichever mode the deployment is no longer in.
app.get("/health", (c) =>
  c.json({
    ok: true,
    service: "admin-rpc",
    verbs: registry.all().length,
    map: { mode: getMapConfig(db).mapMode },
  }),
);
app.use("/server/*", bearerAuth(adminToken));
app.get("/server/status", async (c) => {
  const status = await queryMinecraftStatus();
  return c.json(status, status.status === "online" ? 200 : 503);
});
app.get("/server/presence", async (c) => {
  const presence = await getServerPresence(db);
  return c.json(presence);
});
app.get("/server/vantage/*", async (c) => {
  const artifact = c.req.path.slice("/server/vantage/".length);
  return proxyVantageArtifact(c.req.raw, artifact);
});
app.get("/server/pulse", async (c) => {
  const pulse = await getWorldPulse();
  return c.json(pulse);
});
// Streams a world as a `.tar.gz`: the active world from its newest full
// snapshot (or `?snapshot=<id>`), a dormant world straight off disk. Not an
// RPC verb (the envelope is JSON-only) and deliberately outside the serial
// operations executor — a multi-minute download must not block backups or
// restarts. `web` authenticates the admin caller and pipes this through.
app.get("/server/worlds/:name/archive", async (c) => {
  const name = c.req.param("name");
  const snapshotId = c.req.query("snapshot") || undefined;
  // `web` forwards the authenticated caller so this data-egress path lands a
  // durable `audit_log` row. Re-resolve from the DB and require an approved
  // admin (defense in depth — never trust the header's identity beyond a
  // lookup key, and don't rely solely on web's gate + the shared bearer).
  const callerUserId = c.req.header("x-beacon-user-id") ?? null;
  const requestId = c.req.header("x-beacon-request-id") ?? null;
  const caller = callerUserId ? resolveCaller(db, callerUserId) : null;
  const auditArgs = JSON.stringify({ name, snapshotId: snapshotId ?? null });
  const audit = (
    resultStatus: "ok" | "error",
    resultSummary: string | null,
  ): void => {
    writeAudit(db, {
      actorUserId: caller?.userId ?? null,
      verb: "worlds.download",
      argsJson: auditArgs,
      resultStatus,
      resultSummary,
      requestId,
    });
  };

  if (!caller || caller.status !== "approved" || caller.role !== "admin") {
    audit("error", "forbidden");
    return new Response("forbidden", { status: 403 });
  }

  let exported;
  try {
    exported = await openWorldExport(
      { db, dataDir: mcDataDir, backupsDir, restic },
      { name, snapshotId },
    );
  } catch (err) {
    const status = err instanceof WorldExportError ? err.status : 500;
    const message = err instanceof Error ? err.message : String(err);
    audit("error", message.slice(0, 500));
    return new Response(message, { status });
  }

  // Audited at stream start (mid-stream failures can't change a sent status):
  // the row records which admin exported which world, which is the point.
  audit("ok", `streaming ${exported.filename}`);

  // Kill the producer if the client goes away mid-download (the response
  // stream closing also EPIPEs the child, but be explicit so nothing lingers).
  c.req.raw.signal?.addEventListener("abort", exported.dispose, { once: true });

  return new Response(Readable.toWeb(exported.stream) as ReadableStream, {
    status: 200,
    headers: {
      "content-type": "application/gzip",
      "content-disposition": `attachment; filename="${exported.filename}"`,
      "cache-control": "no-store",
    },
  });
});
app.use("/rpc/*", bearerAuth(adminToken));
app.route("/", buildRpcRouter({ db, registry }));

type Stoppable = { stop: () => void };
const stoppables: Stoppable[] = [];

// ADMIN_RPC_HOST narrows the listener (the all-in-one image binds loopback:
// web is the only caller and runs in the same container).
const server = serve({ fetch: app.fetch, port, hostname: process.env.ADMIN_RPC_HOST || undefined }, (info) => {
  console.log(`admin-rpc listening on :${info.port}`);
  console.log(`registered ${registry.all().length} verb(s)`);
  // Must arm before any RCON/status poller: it parks the itzg fallback on
  // native-pause releases and enables it on legacy releases.
  stoppables.push(startSmartSleepCoordinator());
  stoppables.push(startMapSupervisor(db));

  const logFile = process.env.LOG_FILE;
  if (logFile) {
    // The dispatcher reads its own enable/prefix config each tick, so it's
    // always safe to wire in; it no-ops while the system is disabled.
    const gameCommandRouter = buildGameCommandRouter({ db });
    console.log(`[chat-ingest] tailing ${logFile}`);
    stoppables.push(
      startChatIngestor({ db, filePath: logFile, commandRouter: gameCommandRouter }),
    );
    // Live operator console feed. Independent cursor over the same log file;
    // starts at end-of-file so the console shows new output, not a replay.
    console.log(`[console-tail] tailing ${logFile}`);
    stoppables.push(startConsoleTailer({ db, filePath: logFile }));
  } else {
    console.log("[chat-ingest] LOG_FILE not set; skipping");
    console.log("[console-tail] LOG_FILE not set; skipping");
  }

  // Per-tick path resolvers: read the active LEVEL from managed env so a
  // `worlds.activate` swap that changes LEVEL takes effect on the next
  // poll without restarting admin-rpc. ADVANCEMENTS_DIR / STATS_DIR
  // overrides still win for non-standard layouts.
  const advancementsDirResolver = (): string | null => {
    if (process.env.ADVANCEMENTS_DIR) return process.env.ADVANCEMENTS_DIR;
    if (!process.env.DATA_DIR) return null;
    const level = resolveActiveWorldName(getManagedEnv(db));
    return resolveWorldPlayerDataDir(
      process.env.DATA_DIR,
      level,
      "advancements",
    );
  };
  if (process.env.ADVANCEMENTS_DIR || process.env.DATA_DIR) {
    console.log(
      `[advancement-ingest] scanning ${advancementsDirResolver() ?? "(unresolved)"}`,
    );
    stoppables.push(
      startAdvancementIngestor({ db, advancementsDir: advancementsDirResolver }),
    );
  } else {
    console.log("[advancement-ingest] ADVANCEMENTS_DIR not set; skipping");
  }

  const statsDirResolver = (): string | null => {
    if (process.env.STATS_DIR) return process.env.STATS_DIR;
    if (!process.env.DATA_DIR) return null;
    const level = resolveActiveWorldName(getManagedEnv(db));
    return resolveWorldPlayerDataDir(process.env.DATA_DIR, level, "stats");
  };
  if (process.env.STATS_DIR || process.env.DATA_DIR) {
    console.log(`[stats-ingest] scanning ${statsDirResolver() ?? "(unresolved)"}`);
    stoppables.push(startStatsIngestor({ db, statsDir: statsDirResolver }));
  } else {
    console.log("[stats-ingest] STATS_DIR not set; skipping");
  }

  // Daily summary scheduler. Always runs: even with no stats/log
  // ingest configured, the world-level row is still meaningful and
  // the admin verb (`summary.regenerate`) needs the table writable.
  console.log("[summary-scheduler] armed; next tick at 00:05 UTC");
  stoppables.push(startSummaryScheduler({ db }));

  // Automatic-backup scheduler. Always running; it no-ops every tick
  // until an admin enables a schedule on the backups page.
  console.log("[backup-scheduler] armed; ticking every 60s");
  stoppables.push(startBackupScheduler({ db }));

  // Performance metrics sampler. Always running so the performance page has
  // real history that survives restarts; each tick reads tick health (RCON),
  // container resources (Docker), and player/ping, then persists one point.
  console.log("[metrics-sampler] armed; sampling every ~5s");
  stoppables.push(startMetricsSampler({ db }));

  // Beacon Atlas heartbeat publisher. Always running; every tick is a no-op
  // until an operator enables the public listing on /admin/settings.
  console.log("[beacon-publisher] armed; ticking every 60s");
  stoppables.push(startBeaconPublisher({ db }));

  // In-game Beacon nudge. Polls saved config every minute, then posts over
  // tellraw when due and players are online.
  console.log("[chat-announcer] armed; checking every 60s");
  stoppables.push(
    startChatAnnouncer({
      db,
      publicUrl: process.env.PUBLIC_APP_URL ?? null,
    }),
  );

  // Allowlist reconciler. Continuously converges the server whitelist to the
  // set of approved profiles so operators never sync by hand. Registered as a
  // process singleton so the `allowlist.reconcile` verb and the lifecycle
  // handlers can trigger an immediate, coalesced run.
  console.log("[allowlist-reconciler] armed; ticking every 2m");
  const reconciler = startAllowlistReconciler({ db });
  setAllowlistReconciler(reconciler);
  stoppables.push({
    stop: () => {
      setAllowlistReconciler(null);
      reconciler.stop();
    },
  });

  // Operator (op) reconciler. Converges the server's op list to the set of
  // intended operators (approved admins who haven't opted out) so admins never
  // hand-edit ops.json. Singleton so `ops.reconcile` and people-page actions
  // can trigger an immediate coalesced run.
  console.log("[op-reconciler] armed; ticking every 2m");
  const opReconciler = startOpReconciler({ db });
  setOpReconciler(opReconciler);
  stoppables.push({
    stop: () => {
      setOpReconciler(null);
      opReconciler.stop();
    },
  });

  // Server-config reconciler. Converges the live Minecraft container's env
  // back to the last-applied loadout whenever it has drifted out of band — the
  // self-heal for a compose recreate (a self-upgrade, a manual `docker compose
  // up`) that reverted it to the stale `.env`. A no-op while in sync; the
  // recreate's no-op gate is the final guard against an unnecessary bounce.
  console.log("[server-config-reconciler] armed; ticking every 60s");
  stoppables.push(startServerConfigReconciler({ db }));
});

// Graceful shutdown. Docker sends SIGTERM, then SIGKILL after a grace
// window (10s by default). On SIGTERM we (1) stop accepting new HTTP
// connections, (2) cancel all polling loops so they don't fire mid-
// shutdown and write to a closed db, (3) drop the persistent RCON
// connection, and (4) close the sqlite handle (flushes the WAL). The
// hard 8s deadline keeps us under Docker's default 10s SIGKILL window. When
// the server runs inside admin-rpc (the all-in-one image), it is stopped
// first, and the deadline grows by the time it needs to save the world.
let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal} received; draining`);
  const killTimer = setTimeout(() => {
    console.warn("[shutdown] grace period exceeded; forcing exit");
    process.exit(1);
  }, 8000 + serverHost().releaseGraceMs);
  killTimer.unref();

  for (const s of stoppables) {
    try {
      s.stop();
    } catch (err) {
      console.warn("[shutdown] stop() threw:", err);
    }
  }

  const drained = new Promise<void>((resolve) => {
    server.close((err) => {
      if (err) console.warn("[shutdown] server.close error:", err);
      resolve();
    });
  });

  try {
    await serverHost().release();
  } catch (err) {
    console.warn("[shutdown] server release error:", err);
  }

  await drained;
  await closeServerConnection();

  try {
    // drizzle's `better-sqlite3` driver exposes the underlying handle.
    const handle = (db as unknown as { $client?: { close: () => void } }).$client;
    handle?.close();
  } catch (err) {
    console.warn("[shutdown] db.close error:", err);
  }

  console.log("[shutdown] clean");
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// Last-resort safety net. A stray rejection or emitter error (e.g. a socket
// reset from a dependency restarting under us) would otherwise terminate the
// process; `restart: unless-stopped` would then reboot us and boot recovery
// would reap any in-flight operation as "interrupted by admin-rpc restart".
// Log loudly and keep running so a single transient fault can't bounce the
// backend mid-operation. Targeted handlers (e.g. RCON's "error" listener)
// remain the first line of defense; this only catches what slips past them.
process.on("unhandledRejection", (reason) => {
  console.error("[fatal] unhandledRejection (continuing):", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[fatal] uncaughtException (continuing):", err);
});

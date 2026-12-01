import {
  connectionToRemote,
  deleteBackupRemote,
  getBackupRemote,
  getBackupRemotes,
  redactRemote,
  upsertBackupRemote,
} from "@beacon/shared/backup-remotes-service";
import { snapshotManifestFileName } from "@beacon/shared/snapshot-manifest";
import {
  BACKUP_AUTO_JOB,
  BACKUP_OFFSITE_JOB,
  getBackupAnnounce,
  getBackupJobState,
  getBackupSchedule,
  nextRunTime,
  setBackupAnnounce,
  setBackupSchedule,
} from "@beacon/shared/backup-policy-service";
import type { BackupPolicyDb } from "@beacon/shared/backup-policy-service";
import {
  ensureRepoPassword,
  getBackupEngineConfig,
  redactEngineConfig,
  setBackupEngineConfig,
  setRecoveredEngine,
} from "@beacon/shared/backup-engine-service";
import {
  getBackupCaptureConfig,
  setBackupCaptureConfig,
} from "@beacon/shared/backup-capture-service";
import { defineVerb } from "./registry.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";
import {
  getResticConfigRepairer,
  getResticForgetter,
} from "../lib/backup-engine.js";
import { listSnapshots } from "../lib/backup.js";
import {
  deleteSnapshot,
  getSnapshot,
  renameSnapshot,
  setSnapshotPinned,
} from "../lib/snapshot-store.js";
import { s3GetManifest, s3ListManifests, s3TestRemote } from "../lib/s3-storage.js";

function backupsDir(): string | null {
  return process.env.BACKUPS_DIR ?? null;
}

// Enqueues a snapshot: `full` (world + config) or `config` (config
// only, instant). The handler streams its phases as an operation.
export const create = defineVerb("snapshot.create", async (args, ctx) => {
  const executor = getExecutor();
  const result = executor.enqueue(
    "snapshot.create",
    {
      kind: args.kind ?? "full",
      trigger: "manual",
      reason: args.reason ?? null,
      name: args.name ?? null,
      note: args.note ?? null,
    },
    { requestedByUserId: ctx.caller.userId, requestId: ctx.requestId },
  );
  return { operationId: result.id, alreadyRunning: result.alreadyRunning };
});

export const list = defineVerb("snapshot.list", async () => {
  const dir = backupsDir();
  if (!dir) return { dir: null, snapshots: [] };
  return { dir, snapshots: await listSnapshots(dir) };
});

export const get = defineVerb("snapshot.get", async (args) => {
  const dir = backupsDir();
  if (!dir) return { snapshot: null };
  return { snapshot: await getSnapshot(dir, args.id) };
});

// Enqueues a restore: "switch to this snapshot". Scope + safety-snapshot
// choices are carried on the operation args for the handler.
export const restore = defineVerb("snapshot.restore", async (args, ctx) => {
  if (!args.restoreWorld && !args.restoreConfig) {
    throw new Error("Choose World, Config, or both to restore.");
  }
  const dir = backupsDir();
  if (!dir) throw new Error("BACKUPS_DIR is not configured.");
  const snapshot = await getSnapshot(dir, args.snapshotId);
  if (!snapshot) {
    throw new Error("This snapshot no longer exists.");
  }
  const executor = getExecutor();
  const result = executor.enqueue(
    "snapshot.restore",
    {
      snapshotId: args.snapshotId,
      restoreWorld: args.restoreWorld,
      restoreConfig: args.restoreConfig,
      safetySnapshot: args.safetySnapshot,
      reconcileLoadout: args.reconcileLoadout,
      allowUnsafeVersionDowngrade: args.allowUnsafeVersionDowngrade,
      reason: args.reason ?? null,
      delaySeconds: args.delaySeconds,
      warningMessage: args.warningMessage,
    },
    { requestedByUserId: ctx.caller.userId, requestId: ctx.requestId },
  );
  return { operationId: result.id, alreadyRunning: result.alreadyRunning };
});

export const rename = defineVerb("snapshot.rename", async (args) => {
  const dir = backupsDir();
  if (!dir) throw new Error("BACKUPS_DIR is not configured.");
  const result = await renameSnapshot(dir, args.id, {
    name: args.name,
    note: args.note,
  });
  if (!result.ok) throw new Error(result.reason);
  return { snapshot: result.manifest };
});

export const pin = defineVerb("snapshot.pin", async (args) => {
  const dir = backupsDir();
  if (!dir) throw new Error("BACKUPS_DIR is not configured.");
  const result = await setSnapshotPinned(dir, args.id, args.pinned);
  if (!result.ok) throw new Error(result.reason);
  return { snapshot: result.manifest };
});

export const del = defineVerb("snapshot.delete", async (args) => {
  const dir = backupsDir();
  if (!dir) throw new Error("BACKUPS_DIR is not configured.");
  const existing = await getSnapshot(dir, args.id);
  if (existing?.manifest.pinned) {
    throw new Error("Unpin this snapshot before deleting it.");
  }
  // Reclaim restic repo space when this is a restic-engine snapshot.
  const result = await deleteSnapshot(dir, args.id, getResticForgetter() ?? undefined);
  if (!result.ok) throw new Error(result.reason);
  return { deleted: true };
});

export const remotesList = defineVerb(
  "snapshot.remotes.list",
  async (_args, ctx) => ({
    remotes: getBackupRemotes(ctx.db).map(redactRemote),
  }),
);

export const remotesSave = defineVerb(
  "snapshot.remotes.save",
  async (args, ctx) => ({
    remote: redactRemote(upsertBackupRemote(ctx.db, args)),
  }),
);

export const remotesDelete = defineVerb(
  "snapshot.remotes.delete",
  async (args, ctx) => ({
    deleted: deleteBackupRemote(ctx.db, args.id),
  }),
);

export const remotesTest = defineVerb(
  "snapshot.remotes.test",
  async (args, ctx) => {
    const remote = getBackupRemote(ctx.db, args.id);
    if (!remote) {
      return { ok: false, message: "This remote no longer exists." };
    }
    return s3TestRemote(remote);
  },
);

// Disaster recovery — list the snapshots stored in a bucket from a bare
// connection. Reads only the manifest sidecars (no repo password needed), so a
// fresh host can see what's recoverable before committing the password.
export const remotesBrowse = defineVerb(
  "snapshot.remotes.browse",
  async (args) => ({
    snapshots: await s3ListManifests(connectionToRemote(args)),
  }),
);

// Disaster recovery — restore a snapshot that lives in a remote bucket onto
// this host. Saves the remote + adopts the repository password (configuring the
// beacon), then enqueues a restore that materializes the world from the remote
// restic repo. The manifest is carried inline (it isn't local yet); the world
// bytes stay in the bucket and are pulled by the restore handler.
export const restoreFromRemote = defineVerb(
  "snapshot.restoreFromRemote",
  async (args, ctx) => {
    if (!args.restoreWorld && !args.restoreConfig) {
      throw new Error("Choose World, Config, or both to restore.");
    }
    const dir = backupsDir();
    if (!dir) throw new Error("BACKUPS_DIR is not configured.");

    const connection = connectionToRemote(args);
    const manifest = await s3GetManifest(
      connection,
      snapshotManifestFileName(args.snapshotId),
    );
    if (!manifest) {
      throw new Error(
        "That snapshot's manifest wasn't found in the bucket — check the connection details.",
      );
    }
    if (
      args.restoreWorld &&
      (!manifest.world || manifest.world.engine !== "restic")
    ) {
      throw new Error(
        "This snapshot has no deduplicated world to pull from the remote. Restore it from a local copy instead.",
      );
    }

    // Configure the beacon for ongoing use: persist the remote so future
    // backups copy to the same bucket, and adopt the repo password — but only
    // onto a fresh host, where the local repo will be created with it.
    // setRecoveredEngine refuses to re-key an existing local repo (which would
    // lock it out). The restore handler reads this same config to open the
    // bucket, so we never thread the password through the operation args (those
    // are persisted + shown in the activity stream, which would leak it).
    const saved = upsertBackupRemote(ctx.db, {
      label: `Recovered: ${args.bucket}`,
      enabled: true,
      provider: args.provider,
      bucket: args.bucket,
      endpoint: args.endpoint,
      region: args.region,
      prefix: args.prefix,
      accessKeyId: args.accessKeyId,
      secretAccessKey: args.secretAccessKey,
    });
    setRecoveredEngine(ctx.db, {
      encrypted: args.encrypted,
      password: args.repoPassword,
    });

    const executor = getExecutor();
    const result = executor.enqueue(
      "snapshot.restore",
      {
        snapshotId: args.snapshotId,
        manifest,
        sourceRemoteId: saved.id,
        restoreWorld: args.restoreWorld,
        restoreConfig: args.restoreConfig,
        safetySnapshot: args.safetySnapshot,
        reconcileLoadout: args.reconcileLoadout,
        reason: args.reason ?? "restore from remote",
      },
      { requestedByUserId: ctx.caller.userId, requestId: ctx.requestId },
    );
    return { operationId: result.id, alreadyRunning: result.alreadyRunning };
  },
);

// Disaster recovery — browse the snapshots in an already-configured remote.
// Loads the saved remote (secret included) by id so the admin never re-enters
// credentials they've already stored.
export const remotesBrowseSaved = defineVerb(
  "snapshot.remotes.browseSaved",
  async (args, ctx) => {
    const remote = getBackupRemote(ctx.db, args.id);
    if (!remote) throw new Error("This remote no longer exists.");
    return { snapshots: await s3ListManifests(remote) };
  },
);

// Disaster recovery — restore a snapshot from an already-configured remote.
// Mirrors restoreFromRemote but skips the connection + password re-entry: the
// remote (with its secret) is loaded by id and the repository password is taken
// from the local engine config, which an own-bucket copy already shares. The
// engine config and remotes list are left untouched.
export const restoreFromSaved = defineVerb(
  "snapshot.restoreFromSaved",
  async (args, ctx) => {
    if (!args.restoreWorld && !args.restoreConfig) {
      throw new Error("Choose World, Config, or both to restore.");
    }
    const dir = backupsDir();
    if (!dir) throw new Error("BACKUPS_DIR is not configured.");

    const remote = getBackupRemote(ctx.db, args.remoteId);
    if (!remote) throw new Error("This remote no longer exists.");

    const manifest = await s3GetManifest(
      remote,
      snapshotManifestFileName(args.snapshotId),
    );
    if (!manifest) {
      throw new Error(
        "That snapshot's manifest wasn't found in the bucket — it may have been deleted there.",
      );
    }
    if (
      args.restoreWorld &&
      (!manifest.world || manifest.world.engine !== "restic")
    ) {
      throw new Error(
        "This snapshot has no deduplicated world to pull from the remote. Restore it from a local copy instead.",
      );
    }

    const executor = getExecutor();
    const result = executor.enqueue(
      "snapshot.restore",
      {
        snapshotId: args.snapshotId,
        manifest,
        sourceRemoteId: remote.id,
        // The repo password is read from the local engine config by the restore
        // handler (an own-bucket copy shares it). Never thread it through the
        // operation args: those are persisted to operations.argsJson and shown
        // in the activity stream, which would leak the password.
        restoreWorld: args.restoreWorld,
        restoreConfig: args.restoreConfig,
        safetySnapshot: args.safetySnapshot,
        reconcileLoadout: args.reconcileLoadout,
        reason: args.reason ?? `restore from ${remote.label}`,
      },
      { requestedByUserId: ctx.caller.userId, requestId: ctx.requestId },
    );
    return { operationId: result.id, alreadyRunning: result.alreadyRunning };
  },
);

// The schedule config plus the live state of both clocks: the local
// snapshot cadence (`backup.auto`) and the decoupled offsite copy
// (`backup.offsite`).
function readScheduleState(db: BackupPolicyDb) {
  const schedule = getBackupSchedule(db);
  const job = getBackupJobState(db, BACKUP_AUTO_JOB);
  const offsiteJob = getBackupJobState(db, BACKUP_OFFSITE_JOB);
  const now = Date.now();
  return {
    schedule,
    lastRunAt: job.lastRunAt,
    lastStatus: job.lastStatus,
    nextRunAt: schedule.enabled ? nextRunTime(schedule, now) : null,
    offsiteLastRunAt: offsiteJob.lastRunAt,
    offsiteNextRunAt:
      schedule.enabled && schedule.offsiteEnabled
        ? nextRunTime(schedule, now, schedule.offsiteFrequency)
        : null,
  };
}

export const scheduleGet = defineVerb(
  "snapshot.schedule.get",
  async (_args, ctx) => readScheduleState(ctx.db),
);

export const scheduleSet = defineVerb(
  "snapshot.schedule.set",
  async (args, ctx) => {
    setBackupSchedule(ctx.db, args);
    return readScheduleState(ctx.db);
  },
);

export const announceGet = defineVerb(
  "snapshot.announce.get",
  async (_args, ctx) => getBackupAnnounce(ctx.db),
);

export const announceSet = defineVerb(
  "snapshot.announce.set",
  async (args, ctx) => setBackupAnnounce(ctx.db, args),
);

export const engineGet = defineVerb(
  "snapshot.engine.get",
  async (_args, ctx) => redactEngineConfig(getBackupEngineConfig(ctx.db)),
);

export const engineSet = defineVerb("snapshot.engine.set", async (args, ctx) => {
  const current = getBackupEngineConfig(ctx.db);
  // Changing encryption in place would orphan the existing repo (it'd be keyed
  // to the old setting). Refuse once initialized; engine swaps stay allowed.
  if (current.initialized && current.encrypted !== args.encrypted) {
    throw new Error(
      "The repository already exists, so encryption can't be changed in place. Start a fresh backups directory to change it.",
    );
  }
  const { config, generated } = setBackupEngineConfig(ctx.db, args);
  return redactEngineConfig(config, generated);
});

export const engineRevealPassword = defineVerb(
  "snapshot.engine.revealPassword",
  async (_args, ctx) => {
    const config = getBackupEngineConfig(ctx.db);
    if (!config.encrypted) return { encrypted: false, password: "" };
    // Mint one if encryption is on but no backup has generated it yet, so the
    // admin can pre-save the password before the first snapshot.
    const ensured = ensureRepoPassword(ctx.db);
    return { encrypted: true, password: ensured.config.repoPassword };
  },
);

export const engineRepairAccess = defineVerb(
  "snapshot.engine.repairAccess",
  async (args) => {
    const repair = getResticConfigRepairer();
    if (!repair) {
      throw new Error("restic repository repair is not available.");
    }
    const config = await repair(args);
    return redactEngineConfig(config);
  },
);

export const captureGet = defineVerb(
  "snapshot.capture.get",
  async (_args, ctx) => getBackupCaptureConfig(ctx.db),
);

export const captureSet = defineVerb("snapshot.capture.set", async (args, ctx) =>
  setBackupCaptureConfig(ctx.db, args),
);

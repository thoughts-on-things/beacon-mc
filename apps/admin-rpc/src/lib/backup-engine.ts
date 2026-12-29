// Engine selection for the world facet of a snapshot.
//
// New snapshots prefer restic (dedup + incremental + encrypted). The binary is
// vendored into the admin-rpc image; in dev/CI/sandboxes it is absent, so the
// selector transparently falls back to the tar engine. The choice is made per
// snapshot (the admin can switch engines), but the restic-availability probe is
// cached so we don't shell out `restic version` on every capture.
//
// Restore opens the repo a snapshot was written to by its `repoId`. Today that
// is always the local repo under `BACKUPS_DIR/repo`; remote restic repos (for
// offsite restore) resolve through the same shape.

import {
  ensureRepoPassword,
  getBackupEngineConfig,
  markRepoInitialized,
  setExistingResticRepositoryConfig,
  type BackupEngineConfig,
  type BackupEngineDb,
} from "@beacon/shared/backup-engine-service";
import {
  snapshotArchiveFileName,
  type SnapshotWorld,
} from "@beacon/shared/snapshot-manifest";
import type { BackupRemote } from "@beacon/shared/backup-remotes-service";
import {
  retentionPolicyIsEmpty,
  selectExpiredSnapshots,
  type RetentionPolicy,
} from "@beacon/shared/backup-policy-service";
import { formatBytes } from "@beacon/shared/util";
import {
  Restic,
  beaconIdFromTags,
  beaconSnapshotTag,
  type ResticRepo,
} from "./restic.js";
import type { RemoteUploadResult, WorldCapturer } from "./backup.js";
import type { OperationContext } from "./operations-executor.js";

// The id recorded on a snapshot's world facet for the on-host repo.
export const LOCAL_REPO_ID = "local";

// Forgets restic snapshots behind pruned/deleted Beacon backups.
export type ResticForgetter = (
  worlds: { engine: string; repoId: string | null; resticSnapshotId: string | null }[],
) => Promise<void>;

// Process singleton so synchronous store ops (the `snapshot.delete` verb) can
// reclaim restic repo space without each verb wiring a Restic instance. Set
// once at boot by index.ts; null in tests / when restic is unused.
let resticForgetterSingleton: ResticForgetter | null = null;
export function setResticForgetter(fn: ResticForgetter | null): void {
  resticForgetterSingleton = fn;
}
export function getResticForgetter(): ResticForgetter | null {
  return resticForgetterSingleton;
}

export type ResticConfigRepairer = (input: {
  encrypted: boolean;
  password: string;
}) => Promise<BackupEngineConfig>;

let resticConfigRepairerSingleton: ResticConfigRepairer | null = null;
export function setResticConfigRepairer(fn: ResticConfigRepairer | null): void {
  resticConfigRepairerSingleton = fn;
}
export function getResticConfigRepairer(): ResticConfigRepairer | null {
  return resticConfigRepairerSingleton;
}

export function localResticRepoPath(backupsDir: string): string {
  return `${backupsDir}/repo`;
}

export function localResticRepo(
  backupsDir: string,
  config: { repoPassword: string; encrypted: boolean },
): ResticRepo {
  return {
    location: localResticRepoPath(backupsDir),
    password: config.repoPassword,
    encrypted: config.encrypted,
  };
}

// Cached restic-availability probe. Reset between processes only; the binary
// doesn't appear or vanish mid-run.
let resticHealthy: boolean | null = null;

export async function isResticAvailable(restic: Restic): Promise<boolean> {
  if (resticHealthy === null) {
    resticHealthy = (await restic.version()).ok;
  }
  return resticHealthy;
}

// For tests: clear the cached probe.
export function resetResticHealthCache(): void {
  resticHealthy = null;
}

export type WorldCapturerDeps = {
  db: BackupEngineDb;
  backupsDir: string;
  restic: Restic;
  // The tar engine, used when restic is unconfigured/unavailable.
  tarCapturer: WorldCapturer;
};

export function makeResticConfigRepairer(deps: {
  db: BackupEngineDb;
  backupsDir: string;
  restic: Restic;
}): ResticConfigRepairer {
  return async (input) => {
    const repo = localResticRepo(deps.backupsDir, {
      encrypted: input.encrypted,
      repoPassword: input.password,
    });
    const unlocked = await deps.restic.canUnlock(repo);
    if (!unlocked.ok) {
      throw new Error(
        `Those settings did not unlock the existing backup repository: ${unlocked.detail}`,
      );
    }
    return setExistingResticRepositoryConfig(deps.db, input);
  };
}

// A `WorldCapturer` that dispatches to restic or tar per the saved config.
export function makeWorldCapturer(deps: WorldCapturerDeps): WorldCapturer {
  return async (input) => {
    let config = getBackupEngineConfig(deps.db);
    const useRestic =
      config.engine === "restic" && (await isResticAvailable(deps.restic));
    if (!useRestic) {
      if (config.engine === "restic") {
        input.log(
          "warn",
          "restic engine selected but the restic binary is unavailable; using the tar engine for this snapshot",
        );
      }
      return deps.tarCapturer(input);
    }

    // An encrypted repo needs a password before `init`. Generate one lazily on
    // first use; the admin retrieves it from the dashboard for disaster
    // recovery. Without this the repo would be created with an empty password.
    //
    // Only mint for a genuinely fresh repo. If the repo is already initialized
    // but the configured password is empty, the config has diverged from the
    // repo on disk (e.g. a disaster-recovery adoption gone wrong): minting a new
    // password here would guarantee a "wrong password" failure against the
    // existing repo, so surface the inconsistency instead.
    if (config.encrypted && config.repoPassword.length === 0) {
      if (config.initialized) {
        throw new Error(
          "the backup repository is encrypted but its password is missing from this " +
            "server's config. Retrieve it from Snapshots → Storage, or point BACKUPS_DIR " +
            "at a fresh directory to start a new repository.",
        );
      }
      config = ensureRepoPassword(deps.db).config;
      input.log(
        "info",
        "generated a restic repository password — save it from Snapshots → Storage for disaster recovery",
      );
    }

    const repo = localResticRepo(deps.backupsDir, config);
    if (!config.initialized) {
      input.log("info", "initializing the restic repository (one-time)");
      const initResult = await deps.restic.init(repo);
      if (initResult === "existing") {
        const unlocked = await deps.restic.canUnlock(repo);
        if (!unlocked.ok) {
          throw new Error(
            "the backup repository already exists, but the current storage " +
              "settings cannot unlock it. Use Snapshots → Storage → Repair access " +
              "with the original repository password, or point BACKUPS_DIR at a " +
              `fresh directory. ${unlocked.detail}`,
          );
        }
      }
      markRepoInitialized(deps.db);
    }

    // Capture absolute paths so a restore can recreate the structure
    // deterministically beneath a staging target.
    const absPaths = input.paths.map((p) => `${input.dataDir}/${p}`);
    input.log(
      "info",
      `backing up ${input.paths.join(", ")} to restic (incremental, deduplicated)`,
    );
    const summary = await deps.restic.backup(repo, {
      cwd: input.dataDir,
      paths: absPaths,
      excludes: input.excludes,
      tags: [
        "beacon",
        beaconSnapshotTag(input.snapshotId),
        `level=${input.levelName}`,
      ],
    });
    if (summary.unreadable.length > 0) {
      const shown = summary.unreadable.slice(0, 5).join(", ");
      const more = summary.unreadable.length - 5;
      input.log(
        "warn",
        `this backup is missing ${summary.unreadable.length} file(s) that could not be read: ` +
          `${shown}${more > 0 ? ` and ${more} more` : ""}`,
      );
    }
    input.log(
      "info",
      `restic snapshot ${summary.snapshotId.slice(0, 8)}: ` +
        `+${formatBytes(summary.dataAddedBytes)} added after dedup ` +
        `(world ${formatBytes(summary.totalBytesProcessed)})`,
    );
    return {
      engine: "restic",
      levelName: input.levelName,
      // No file at this path; kept as a stable label for the tar-shaped name.
      archiveName: snapshotArchiveFileName(input.snapshotId),
      archivePaths: input.paths,
      excludes: [...(input.excludes ?? [])],
      sizeBytes: summary.totalBytesProcessed,
      resticSnapshotId: summary.snapshotId,
      repoId: LOCAL_REPO_ID,
      deltaBytes: summary.dataAddedBytes,
      // Filled by the caller from the live level.dat (engine layer can't read it).
      dataVersion: null,
      versionName: null,
    };
  };
}

// Resolve the restic repo a snapshot's world facet lives in. Local for now;
// the hook for remote restic repos (offsite restore) lands here.
export function resolveRepoById(
  repoId: string,
  backupsDir: string,
  config: { repoPassword: string; encrypted: boolean },
): ResticRepo | null {
  if (repoId === LOCAL_REPO_ID) return localResticRepo(backupsDir, config);
  return null;
}

// Build the restic repo spec + backend env for an S3-compatible remote. The
// same credentials Beacon already stores for the remote drive restic's S3
// backend. The repo lives under `<prefix>/restic` so it never collides with
// any legacy whole-file tarballs in the same bucket.
//
// NOTE: the exact `s3:` URL shape is restic-version- and provider-sensitive;
// this is unit-tested for construction but needs a live-stack pass to confirm
// end-to-end against each provider. The local repo (source of truth) is
// unaffected if a remote copy fails.
export function remoteResticRepo(
  remote: {
    endpoint: string;
    region: string;
    bucket: string;
    prefix: string;
    accessKeyId: string;
    secretAccessKey: string;
  },
  password: string,
  encrypted: boolean,
): ResticRepo {
  // Keep the endpoint's scheme: restic treats `s3:host/...` (and `s3:https://`)
  // as HTTPS, and only `s3:http://...` as plaintext. Stripping it would break
  // http-only stores like a local MinIO. Bare AWS uses the default host.
  const host = remote.endpoint.trim() || "s3.amazonaws.com";
  const path = [remote.bucket, remote.prefix, "restic"]
    .flatMap((s) => s.split("/"))
    .map((s) => s.trim())
    .filter(Boolean)
    .join("/");
  return {
    location: `s3:${host}/${path}`,
    password,
    encrypted,
    backendEnv: {
      AWS_ACCESS_KEY_ID: remote.accessKeyId,
      AWS_SECRET_ACCESS_KEY: remote.secretAccessKey,
      ...(remote.region ? { AWS_DEFAULT_REGION: remote.region } : {}),
    },
  };
}

// Prunes each enabled offsite remote to the shared retention policy so an
// offsite bucket never grows unbounded (the "lean remote"). `restic copy`
// re-IDs snapshots, so we map each remote snapshot back to its beacon id via
// the `beacon-snap=<id>` tag, drop the pinned/safety ids the caller marks
// exempt, and run the SAME grandfather-father-son selection Beacon applies
// locally — then forget the resulting remote ids. Best-effort per remote: an
// unreachable or mis-keyed remote must never fail the offsite operation.
export function makeResticRemoteForgetter(deps: {
  db: BackupEngineDb;
  backupsDir: string;
  restic: Restic;
  listRemotes: () => BackupRemote[];
}): (
  policy: RetentionPolicy,
  exemptBeaconIds: ReadonlySet<string>,
) => Promise<void> {
  return async (policy, exemptBeaconIds) => {
    if (retentionPolicyIsEmpty(policy)) return;
    const config = getBackupEngineConfig(deps.db);
    const enabled = deps.listRemotes().filter((r) => r.enabled);
    for (const remote of enabled) {
      try {
        const repo = remoteResticRepo(
          remote,
          config.repoPassword,
          config.encrypted,
        );
        const snaps = await deps.restic.snapshots(repo);
        // Map remote restic snapshots → beacon ids; skip untagged + exempt.
        const candidates: { id: string; createdAt: number }[] = [];
        for (const s of snaps) {
          const beaconId = beaconIdFromTags(s.tags);
          if (!beaconId || exemptBeaconIds.has(beaconId)) continue;
          const createdAt = Date.parse(s.time);
          if (Number.isNaN(createdAt)) continue;
          candidates.push({ id: s.id, createdAt });
        }
        const expired = selectExpiredSnapshots(candidates, policy);
        if (expired.length > 0) {
          await deps.restic.forget(repo, { snapshotIds: expired, prune: true });
        }
      } catch {
        // Best-effort: leave this remote as-is and move on.
      }
    }
  };
}

// Forgets the restic snapshots behind pruned/deleted Beacon backups, grouped
// by repo, with a single `--prune` per repo so reclaiming space is cheap. The
// local repo is forgotten here by explicit id; enabled offsite repos are pruned
// to the same policy by `makeResticRemoteForgetter` on the offsite-sync clock.
export function makeResticForgetter(deps: {
  db: BackupEngineDb;
  backupsDir: string;
  restic: Restic;
}): (worlds: { engine: string; repoId: string | null; resticSnapshotId: string | null }[]) => Promise<void> {
  return async (worlds) => {
    const config = getBackupEngineConfig(deps.db);
    const ids = worlds
      .filter((w) => w.engine === "restic" && w.repoId === LOCAL_REPO_ID && w.resticSnapshotId)
      .map((w) => w.resticSnapshotId as string);
    if (ids.length === 0) return;
    const repo = localResticRepo(deps.backupsDir, config);
    await deps.restic.forget(repo, { snapshotIds: ids, prune: true });
  };
}

// Copies a freshly-created restic snapshot to each enabled offsite remote
// (chunk-level, so only the delta the destination lacks is transferred). A
// per-remote failure is recorded, never thrown: the local snapshot already
// succeeded and an unreachable remote must not fail the operation — same
// guarantee as the legacy whole-file uploader.
export function makeResticRemoteCopier(deps: {
  db: BackupEngineDb;
  backupsDir: string;
  restic: Restic;
  listRemotes: () => BackupRemote[];
}): (ctx: OperationContext, world: SnapshotWorld) => Promise<RemoteUploadResult[]> {
  return async (ctx, world) => {
    if (world.engine !== "restic" || !world.resticSnapshotId) return [];
    const config = getBackupEngineConfig(deps.db);
    const enabled = deps.listRemotes().filter((r) => r.enabled);
    if (enabled.length === 0) return [];
    const from = localResticRepo(deps.backupsDir, config);
    ctx.phase("uploading", 0.95);
    const results: RemoteUploadResult[] = [];
    for (const remote of enabled) {
      ctx.log("info", `copying to ${remote.label} (restic, incremental)…`);
      try {
        const to = remoteResticRepo(remote, config.repoPassword, config.encrypted);
        await deps.restic.init(to); // idempotent: a first copy creates the repo
        await deps.restic.copy(from, to, { snapshotId: world.resticSnapshotId });
        ctx.log("info", `copied to ${remote.label}`);
        results.push({ remoteId: remote.id, label: remote.label, ok: true, message: "copied (restic)" });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        ctx.log(
          "warn",
          `copy to ${remote.label} failed: local snapshot kept: ${message}`,
        );
        results.push({ remoteId: remote.id, label: remote.label, ok: false, message });
      }
    }
    return results;
  };
}

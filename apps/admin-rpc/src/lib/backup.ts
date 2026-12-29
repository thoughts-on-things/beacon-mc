// Snapshot create primitive. A snapshot runs as an operation (kind
// `snapshot.create`) so the UI streams its phases the same way it
// streams a restart.
//
// A snapshot has two facets:
//
//   - config: loader, MC version, managed env, mod list. Captured into
//     a `<id>.snapshot.json` manifest sidecar. Always written.
//   - world : `data/world/` + `data/config/`, archived into a
//     `<id>.data.tar.gz` sibling. Heavy. Only for `kind: "full"`.
//
// A `full` snapshot runs the canonical Minecraft-safe sequence:
//
//   save-off          → pause autosave so chunks stop changing on disk
//   save-all flush    → force a synchronous write of the live world
//   tar -czf …        → archive the now-stable data directories
//   save-on           → re-enable autosave
//
// `save-on` is restored in every exit path (including a failed archive).
// If the server is offline, RCON is unreachable: that's fine: nothing
// is writing the world, so we archive directly and skip the save dance.
//
// A `config` snapshot skips the world entirely: it captures only the
// manifest, so it is instant and tiny: a reusable "server recipe".
//
// After a successful archive the files are optionally pushed to each
// enabled S3-compatible backup remote. A remote upload failure is
// logged as a warning, not an operation failure: the local files are
// the source of truth, and a remote being down must not fail an
// otherwise-good snapshot.

import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import type { BackupRemote } from "@beacon/shared/backup-remotes-service";
import {
  type BackupAnnounce,
  DEFAULT_BACKUP_ANNOUNCE,
  type RetentionPolicy,
  retentionPolicyIsEmpty,
  selectExpiredSnapshots,
} from "@beacon/shared/backup-policy-service";
import {
  isSafetyTrigger,
  parseSnapshotManifest,
  SNAPSHOT_MANIFEST_SCHEMA_VERSION,
  snapshotArchiveFileName,
  snapshotIdFromManifestFile,
  snapshotManifestFileName,
  type SnapshotKind,
  type SnapshotManifest,
  type SnapshotServerConfig,
  type SnapshotTrigger,
  type SnapshotWorld,
} from "@beacon/shared/snapshot-manifest";
import { getOperation } from "@beacon/shared/operations-service";
import { formatBytes } from "@beacon/shared/util";
import { gameServer, type ServerControl } from "./server/index.js";
import { readWorldVersionForLevel } from "./level-dat.js";
import type { OperationContext, OperationHandler } from "./operations-executor.js";

// A world tar can take minutes on a large map; the cap is a backstop
// against a wedged `tar`, not an expected ceiling. The operation is
// serial, so a hung archive would otherwise block every later op.
const ARCHIVE_TIMEOUT_MS = 30 * 60 * 1000;

// `data/` subpaths a full snapshot tries to archive. `world` is the
// level dir (its real name resolved at runtime); `config` holds per-mod
// configuration that `MODRINTH_PROJECTS` alone does not restore. A path
// that does not exist on disk is skipped, not an error: a plugin
// loader may have no `config/`.
const SNAPSHOT_DATA_PATHS = ["config"] as const;

export type BackupArchiver = (input: {
  dataDir: string;
  // `data/`-relative paths to bundle. Always non-empty.
  paths: string[];
  // Exclude globs (filename-anchored regenerable caches; see
  // backup-capture-service). Each becomes a tar `--exclude`. Omitted ⇒ none.
  excludes?: string[];
  outPath: string;
  log: (message: string) => void;
}) => Promise<void>;

// Captures the world facet with one storage engine and returns the manifest
// world record. Injected so the create handler stays engine-agnostic: the
// save dance (save-off → flush → … → save-on) wraps this, and only this step
// differs between the restic (dedup/incremental) and tar (legacy) engines.
// A failure must clean up any partial output before throwing; the handler
// re-enables autosave on every path.
export type WorldCapturer = (input: {
  dataDir: string;
  backupsDir: string;
  // `data/`-relative paths to capture (the level dir, plus config/). Non-empty.
  paths: string[];
  // Filename-anchored exclude globs for regenerable caches (see
  // backup-capture-service). Already passed through the safety guard by the
  // caller. Omitted ⇒ capture everything.
  excludes?: string[];
  snapshotId: string;
  levelName: string;
  log: (level: "info" | "warn" | "error", message: string) => void;
}) => Promise<SnapshotManifest["world"]>;

// Uploads one finished file to one remote. Injected so the handler
// stays unit-testable without a real `rclone` or network.
export type BackupRemoteUploader = (input: {
  remote: BackupRemote;
  localPath: string;
  fileName: string;
}) => Promise<void>;

// Per-remote outcome, recorded on the manifest so the UI can show where
// a snapshot landed. A `false` `ok` never fails the operation.
export type RemoteUploadResult = {
  remoteId: string;
  label: string;
  ok: boolean;
  message: string;
};

export type BackupHandlerOptions = {
  dataDir: string;
  backupsDir: string;
  // Captures the world facet. Omitted ⇒ the tar engine (built from
  // `archiver`). index.ts injects a restic-or-tar capturer chosen from the
  // saved engine config + binary availability.
  worldCapturer?: WorldCapturer;
  // Injected for tests so the tar capturer can run without a real `tar`.
  archiver?: BackupArchiver;
  // The server's save + broadcast controls. Injected for tests; defaults to
  // the live server connection.
  control?: Pick<ServerControl, "broadcast" | "save" | "setAutosave">;
  // Returns the configured backup remotes. Injected so the handler
  // reads sqlite-backed config without holding a db handle itself.
  // Omitted ⇒ no remotes, so the upload phase is skipped entirely.
  listRemotes?: () => BackupRemote[];
  // Uploads a file to a remote. Omitted ⇒ upload phase skipped.
  uploadRemote?: BackupRemoteUploader;
  // Filename-anchored exclude globs for regenerable caches (e.g. the Distant
  // Horizons LOD database), read once per snapshot. Already guarded against
  // matching real save data by the caller. Omitted ⇒ capture everything.
  getExcludes?: () => string[];
  // The local-retention policy (keep-last + GFS tiers) applied after a
  // successful full snapshot. Omitted ⇒ keep everything.
  getRetentionPolicy?: () => RetentionPolicy;
  // Forgets the restic snapshots of pruned restic-engine backups so a pruned
  // snapshot reclaims repo space, not just its sidecar. Omitted ⇒ tar-only.
  forgetResticWorlds?: (worlds: SnapshotWorld[]) => Promise<void>;
  // Copies a freshly-created restic snapshot to the enabled offsite restic
  // repos (chunk-level, so only the delta ships). Omitted ⇒ the tar upload
  // path (whole-file) is used instead. Returns per-remote outcomes.
  copyResticToRemotes?: (
    ctx: OperationContext,
    world: SnapshotWorld,
  ) => Promise<RemoteUploadResult[]>;
  // In-game announcement config, read once per snapshot. Omitted ⇒ no
  // announcements.
  getAnnounce?: () => BackupAnnounce;
  // Captures the config facet (loader, version, managed env, mods).
  // Injected so the handler does not depend on the Docker socket
  // directly. Tests may omit — a minimal stub config is used in that case.
  captureServerConfig?: () => Promise<SnapshotServerConfig>;
  // Recorded on the manifest for forward-compat diagnostics.
  beaconVersion?: string;
  now?: () => Date;
};

// UTC timestamp safe for a filename: `20260515-132405`. Sorts
// lexically in chronological order, which the listing relies on.
export function backupStamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}` +
    `-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}`
  );
}

// A snapshot id: `snap_<stamp>`. Sorts chronologically; the archive
// and manifest file names derive from it.
export function snapshotId(date: Date): string {
  return `snap_${backupStamp(date)}`;
}

// Shells out to GNU/BusyBox tar. Exit 0 is clean; exit 1 is tar's
// "some files differ" warning: with autosave paused this should not
// happen, but if it does the archive is still usable, so we log and
// continue. Exit >=2 is fatal.
export const defaultBackupArchiver: BackupArchiver = ({
  dataDir,
  paths,
  excludes,
  outPath,
  log,
}) =>
  new Promise<void>((resolve, reject) => {
    // `--exclude` must precede the path operands it applies to. GNU tar matches
    // each glob against the archived member name (`world/…`), with `**/`
    // absorbing the leading directories so a filename-anchored rule still hits.
    const excludeArgs = (excludes ?? []).flatMap((e) => ["--exclude", e]);
    const proc = spawn(
      "tar",
      ["-czf", outPath, "-C", dataDir, ...excludeArgs, ...paths],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`tar timed out after ${ARCHIVE_TIMEOUT_MS}ms`));
    }, ARCHIVE_TIMEOUT_MS);

    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
        return;
      }
      if (code === 1) {
        log(`tar reported changed files (exit 1); archive kept: ${stderr.trim()}`);
        resolve();
        return;
      }
      reject(new Error(`tar exited ${code}: ${stderr.trim() || "no stderr"}`));
    });
  });

// The legacy tar engine, as a `WorldCapturer`: a single `<id>.data.tar.gz`
// sibling archive. Default when restic is unconfigured or unavailable, and
// still the read path for every historical snapshot.
export function makeTarCapturer(archiver: BackupArchiver): WorldCapturer {
  return async ({ dataDir, backupsDir, paths, excludes, snapshotId, levelName, log }) => {
    const archiveName = snapshotArchiveFileName(snapshotId);
    const outPath = `${backupsDir}/${archiveName}`;
    log("info", `archiving ${paths.join(", ")} → ${archiveName}`);
    try {
      await archiver({ dataDir, paths, excludes, outPath, log: (m) => log("warn", m) });
    } catch (err) {
      await rm(outPath, { force: true }).catch(() => {});
      throw err;
    }
    const st = await stat(outPath);
    log("info", `world archived: ${formatBytes(st.size)} written to ${archiveName}`);
    return {
      engine: "tar",
      levelName,
      archiveName,
      archivePaths: paths,
      excludes: [...(excludes ?? [])],
      sizeBytes: st.size,
      resticSnapshotId: null,
      repoId: null,
      deltaBytes: null,
      // Filled by the caller from the live level.dat (engine layer can't read it).
      dataVersion: null,
      versionName: null,
    };
  };
}

// On-disk view of one snapshot: its manifest plus whether the heavy
// world archive is actually present (a config-only snapshot has none;
// a full snapshot whose archive was pruned offsite-only is "missing").
export type SnapshotListing = {
  manifest: SnapshotManifest;
  // True when `world` is set and the archive file exists on disk.
  archivePresent: boolean;
  // Bytes of the world archive on disk, or 0 when absent.
  archiveBytes: number;
};

// Lists every snapshot in `backupsDir`, newest first. Reads each
// `*.snapshot.json` sidecar. Stray archives without a sidecar are
// ignored.
export async function listSnapshots(
  backupsDir: string,
): Promise<SnapshotListing[]> {
  let entries: string[];
  try {
    entries = await readdir(backupsDir);
  } catch {
    return [];
  }
  const listings: SnapshotListing[] = [];

  for (const name of entries) {
    if (!name.endsWith(".snapshot.json")) continue;
    let manifest: SnapshotManifest | null;
    try {
      manifest = parseSnapshotManifest(await readFile(`${backupsDir}/${name}`, "utf8"));
    } catch {
      manifest = null;
    }
    if (!manifest) continue;
    if (manifest.id !== snapshotIdFromManifestFile(name)) continue;
    let archivePresent = false;
    let archiveBytes = 0;
    if (manifest.world) {
      if (manifest.world.engine === "restic") {
        // The restic repository is the source of truth for these bytes; there
        // is no sibling archive to stat. Trust the manifest for the headline
        // size. A deeper "is the restic snapshot still in the repo" check is a
        // reconcile concern, not a per-listing cost.
        archivePresent = true;
        archiveBytes = manifest.world.sizeBytes;
      } else {
        try {
          const st = await stat(`${backupsDir}/${manifest.world.archiveName}`);
          archivePresent = st.isFile();
          archiveBytes = st.size;
        } catch {
          // Archive gone (pruned, or only offsite): manifest still lists it.
        }
      }
    }
    listings.push({ manifest, archivePresent, archiveBytes });
  }

  listings.sort((a, b) => b.manifest.createdAt - a.manifest.createdAt);
  return listings;
}

// Pushes finished files to every enabled remote, logging each outcome
// into the operation stream. Per-remote failures are caught and
// recorded: they never throw, because the local snapshot already
// succeeded and a remote being unreachable must not fail the op.
export async function uploadToRemotes(
  ctx: OperationContext,
  remotes: BackupRemote[],
  uploader: BackupRemoteUploader,
  files: ReadonlyArray<{ localPath: string; fileName: string }>,
): Promise<RemoteUploadResult[]> {
  const enabled = remotes.filter((r) => r.enabled);
  if (enabled.length === 0 || files.length === 0) return [];

  ctx.phase("uploading", 0.95);
  const results: RemoteUploadResult[] = [];
  for (const remote of enabled) {
    ctx.log("info", `uploading to ${remote.label}…`);
    try {
      for (const file of files) {
        await uploader({ remote, localPath: file.localPath, fileName: file.fileName });
      }
      ctx.log("info", `uploaded to ${remote.label}`);
      results.push({
        remoteId: remote.id,
        label: remote.label,
        ok: true,
        message: "uploaded",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.log(
        "warn",
        `upload to ${remote.label} failed: local snapshot kept: ${message}`,
      );
      results.push({
        remoteId: remote.id,
        label: remote.label,
        ok: false,
        message,
      });
    }
  }
  return results;
}

// Combines the restic-copy outcome with the sidecar-upload outcome per remote:
// a remote is `ok` only if both succeeded, so a copied-but-not-described remote
// is reported as failed (it can't restore config/metadata after a host loss).
// Remotes present in only one set carry through unchanged.
export function mergeUploadResults(
  copy: RemoteUploadResult[],
  sidecar: RemoteUploadResult[],
): RemoteUploadResult[] {
  const sidecarById = new Map(sidecar.map((r) => [r.remoteId, r]));
  const merged = copy.map((c) => {
    if (!c.ok) return c; // copy already failed: keep that reason
    const s = sidecarById.get(c.remoteId);
    if (!s || s.ok) return c; // no sidecar result, or both ok
    // Copy ok but sidecar failed → degrade this remote.
    return {
      ...c,
      ok: false,
      message: `world copied but manifest upload failed: ${s.message}`,
    };
  });
  // Any sidecar-only remotes (shouldn't happen — same enabled set — but be safe).
  for (const s of sidecar) {
    if (!merged.some((m) => m.remoteId === s.remoteId)) merged.push(s);
  }
  return merged;
}

// Enforces the local-retention policy: keeps the snapshots selected by the
// grandfather-father-son tiers (keep-last + daily/weekly/monthly) and deletes
// the rest, archive + manifest together. Config-only snapshots are tiny and
// never pruned. Pinned snapshots and the automatic `pre-*` safety snapshots are
// exempt — they are deliberate restore points. An empty policy means "keep
// all". Because the just-finished snapshot is always the newest, a non-empty
// policy can never delete every snapshot. Returns the ids removed.
export async function pruneBackups(
  backupsDir: string,
  policy: RetentionPolicy,
  // Forgets the restic snapshots of pruned restic-engine backups, batched so
  // the heavy `forget --prune` runs once per pass. Omitted ⇒ tar-only prune
  // (restic snapshots would be left in the repo).
  forgetResticWorlds?: (worlds: SnapshotWorld[]) => Promise<void>,
): Promise<string[]> {
  if (retentionPolicyIsEmpty(policy)) return [];
  const listings = await listSnapshots(backupsDir); // newest-first
  const prunable = listings.filter(
    (l) =>
      l.manifest.kind === "full" &&
      !l.manifest.pinned &&
      // Automatic pre-* safety captures are deliberate undo points: never
      // pruned. Centralized in `isSafetyTrigger` so adding a trigger can't
      // silently make its safety snapshots prunable (or invisible).
      !isSafetyTrigger(l.manifest.trigger),
  );
  // GFS selection decides which prunable snapshots to drop (honoring every
  // tier), so the daily/weekly/monthly controls actually take effect.
  const expiredIds = new Set(
    selectExpiredSnapshots(
      prunable.map((l) => ({ id: l.manifest.id, createdAt: l.manifest.createdAt })),
      policy,
    ),
  );
  const deleted: string[] = [];
  const forgottenWorlds: SnapshotWorld[] = [];
  for (const listing of prunable) {
    if (!expiredIds.has(listing.manifest.id)) continue;
    try {
      await deleteSnapshotFiles(backupsDir, listing.manifest);
      deleted.push(listing.manifest.id);
      if (listing.manifest.world?.engine === "restic") {
        forgottenWorlds.push(listing.manifest.world);
      }
    } catch {
      // Unwritable / vanished: leave it; not worth failing a snapshot.
    }
  }
  if (forgetResticWorlds && forgottenWorlds.length > 0) {
    // Best-effort: a repo hiccup must not fail an otherwise-good snapshot.
    // The orphaned restic snapshots are reclaimable by a later prune.
    await forgetResticWorlds(forgottenWorlds).catch(() => {});
  }
  return deleted;
}

// Removes a snapshot's on-disk files: the world archive (if any) and
// the manifest sidecar. `rm` is forced, so a legacy snapshot (which has
// no sidecar) is handled the same way: the missing path is a no-op.
export async function deleteSnapshotFiles(
  backupsDir: string,
  manifest: SnapshotManifest,
): Promise<void> {
  if (manifest.world) {
    await rm(`${backupsDir}/${manifest.world.archiveName}`, { force: true });
  }
  await rm(`${backupsDir}/${snapshotManifestFileName(manifest.id)}`, {
    force: true,
  });
}

// Reads the snapshot args carried on the operation row.
type SnapshotArgs = {
  kind?: SnapshotKind;
  trigger?: SnapshotTrigger;
  reason?: string | null;
  name?: string | null;
  note?: string | null;
  // Whether to push this snapshot to enabled offsite remotes inline. Default
  // true (a manual "Snapshot now" should land offsite immediately). The
  // scheduled local cadence passes false: offsite copy is decoupled onto its
  // own slower clock via the `snapshot.offsiteSync` operation, so a 15-minute
  // local cadence doesn't hammer S3 96 times a day.
  uploadOffsite?: boolean;
};

export function makeBackupCreateHandler(
  opts: BackupHandlerOptions,
): OperationHandler {
  const archiver = opts.archiver ?? defaultBackupArchiver;
  const worldCapturer = opts.worldCapturer ?? makeTarCapturer(archiver);
  const control = opts.control ?? gameServer().control;
  const listRemotes = opts.listRemotes ?? (() => []);
  const uploadRemote = opts.uploadRemote;
  const getExcludes = opts.getExcludes ?? (() => []);
  const getRetentionPolicy =
    opts.getRetentionPolicy ??
    (() => ({
      keepLast: 0,
      keepHourly: 0,
      keepDaily: 0,
      keepWeekly: 0,
      keepMonthly: 0,
    }));
  const forgetResticWorlds = opts.forgetResticWorlds;
  const copyResticToRemotes = opts.copyResticToRemotes;
  const getAnnounce = opts.getAnnounce ?? (() => DEFAULT_BACKUP_ANNOUNCE);
  const captureServerConfig = opts.captureServerConfig;
  const now = opts.now ?? (() => new Date());

  // Posts a message to every player. Best-effort: a failure (server
  // offline or unreachable) is swallowed: an announcement must never fail a
  // snapshot.
  const announce = async (message: string): Promise<void> => {
    if (!message) return;
    try {
      await control.broadcast({ text: message, color: "aqua" });
    } catch {
      // Server offline / unreachable: nothing to announce to.
    }
  };

  return async (ctx): Promise<SnapshotManifest> => {
    const args = (ctx.args ?? {}) as SnapshotArgs;
    const kind: SnapshotKind = args.kind === "config" ? "config" : "full";
    const trigger: SnapshotTrigger = args.trigger ?? "manual";
    const createdAt = now().getTime();
    const id = snapshotId(now());

    // Who asked for it: read off the operation row the executor
    // created. Tolerates a missing row (tests, or a manifest-only run).
    let createdByUserId: string | null = null;
    try {
      createdByUserId = getOperation(ctx.db, ctx.operationId)?.requestedByUserId ?? null;
    } catch {
      createdByUserId = null;
    }

    const announceConfig = getAnnounce();
    ctx.phase("preparing", 0.05);
    if (announceConfig.enabled && kind === "full") {
      await announce(announceConfig.startMessage);
    }

    await mkdir(opts.backupsDir, { recursive: true });
    try {
      await access(opts.backupsDir, constants.W_OK);
    } catch {
      throw new Error(
        `backups directory is not writable by admin-rpc at ${opts.backupsDir}; restart admin-rpc so its entrypoint can fix ownership, or chown/chmod the host ./backups directory`,
      );
    }

    // Config facet: captured for every snapshot kind.
    const server: SnapshotServerConfig = captureServerConfig
      ? await captureServerConfig()
      : {
          loaderId: "paper",
          loaderLabel: "Paper",
          mcVersion: null,
          managedEnv: {},
          mods: [],
        };
    const levelName = server.managedEnv.LEVEL?.trim() || "world";

    let world: SnapshotManifest["world"] = null;
    let uploads: RemoteUploadResult[] = [];

    if (kind === "full") {
      const worldPath = `${opts.dataDir}/${levelName}`;
      try {
        await access(worldPath);
      } catch {
        throw new Error(`world directory not found at ${worldPath}`);
      }

      // Resolve which `data/` paths to archive: the world dir always,
      // plus any optional path (config/) that exists on disk.
      const archivePaths = [levelName];
      for (const extra of SNAPSHOT_DATA_PATHS) {
        try {
          await access(`${opts.dataDir}/${extra}`);
          archivePaths.push(extra);
        } catch {
          // Not present (e.g. a plugin loader with no config/): skip.
        }
      }

      // Pause autosave + flush. If the server is unreachable it is
      // offline: nothing is writing the world, so archiving directly
      // is safe and we just skip the save dance.
      let pausedAutosave = false;
      ctx.phase("flushing", 0.2);
      try {
        await control.setAutosave(false);
        await control.save({ flush: true });
        pausedAutosave = true;
        ctx.log("info", "autosave paused and world flushed to disk");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log(
          "warn",
          `could not pause autosave (${msg}): archiving directly; safe if the server is offline`,
        );
      }

      // Regenerable caches to skip (e.g. the Distant Horizons LOD database).
      // The set is already guarded against matching real save data; surface it
      // so the operation log is honest about what the snapshot omits.
      const excludes = getExcludes();
      if (excludes.length > 0) {
        ctx.log(
          "info",
          `skipping regenerable caches (rebuilt on demand): ${excludes.join(", ")}`,
        );
      }

      // Capture the now-stable world with the active engine (restic when
      // configured + available, else tar). The save dance is engine-
      // independent: both engines read the live world, so both need autosave
      // paused. The capturer is the only engine-specific step.
      await ctx.host.shareFiles(archivePaths.map((p) => `${opts.dataDir}/${p}`));
      let captureError: unknown = null;
      let captured: SnapshotManifest["world"] = null;
      ctx.phase("archiving", 0.55);
      try {
        captured = await worldCapturer({
          dataDir: opts.dataDir,
          backupsDir: opts.backupsDir,
          paths: archivePaths,
          excludes,
          snapshotId: id,
          levelName,
          log: (level, m) => ctx.log(level, m),
        });
      } catch (err) {
        captureError = err;
      }

      // Always restore autosave if we paused it: even when the capture
      // failed. Leaving save-off on would silently stop the world from
      // persisting.
      ctx.phase("finalizing", 0.85);
      if (pausedAutosave) {
        try {
          await control.setAutosave(true);
          ctx.log("info", "autosave re-enabled");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (captureError) {
            ctx.log(
              "error",
              `also failed to re-enable autosave: ${msg}: run /save-on in-game`,
            );
          } else {
            throw new Error(
              `snapshot archived but failed to re-enable autosave: ${msg}: run /save-on in-game`,
            );
          }
        }
      } else {
        ctx.log(
          "info",
          "autosave was not paused (server offline): nothing to restore",
        );
      }

      if (captureError || !captured) {
        const msg =
          captureError instanceof Error
            ? captureError.message
            : String(captureError ?? "no world captured");
        throw new Error(`snapshot archive failed: ${msg}`);
      }

      // Stamp the world's real version (read from the live level.dat) onto the
      // manifest. This is the truth a restore must respect — independent of the
      // captured `VERSION` env, which can drift from the bytes on disk. Best
      // effort: a world with no readable level.dat just leaves the fields null.
      const realVersion = await readWorldVersionForLevel(opts.dataDir, levelName);
      world = {
        ...captured,
        dataVersion: realVersion?.dataVersion ?? null,
        versionName: realVersion?.versionName ?? null,
      };
      if (realVersion?.versionName) {
        ctx.log(
          "info",
          `world '${levelName}' is Minecraft ${realVersion.versionName}` +
            (realVersion.dataVersion != null
              ? ` (data version ${realVersion.dataVersion})`
              : ""),
        );
      }
    } else {
      ctx.phase("capturing-config", 0.5);
      ctx.log("info", "config-only snapshot: no world archive");
    }

    // Write the manifest sidecar: the source of truth for this snapshot.
    ctx.phase("writing-manifest", 0.9);
    const manifest: SnapshotManifest = {
      schemaVersion: SNAPSHOT_MANIFEST_SCHEMA_VERSION,
      id,
      name: args.name?.trim() || null,
      note: args.note?.trim() || null,
      kind,
      trigger,
      pinned: false,
      createdAt,
      createdByUserId,
      operationId: ctx.operationId,
      beaconVersion: opts.beaconVersion ?? null,
      server,
      world,
      integrity: null,
      uploads: [],
    };
    const manifestName = snapshotManifestFileName(id);
    const manifestPath = `${opts.backupsDir}/${manifestName}`;
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

    // Offsite copies. Two engine-specific paths:
    //   - restic: `restic copy` the snapshot to each enabled offsite repo
    //     (chunk-level, so only the delta ships). The manifest still rides the
    //     whole-file uploader so a remote bucket also holds the sidecar.
    //   - tar   : upload the archive (if any) + manifest as whole files.
    //
    // Skipped when `uploadOffsite` is false (the scheduled local cadence): the
    // `snapshot.offsiteSync` job copies offsite on its own slower clock.
    const wantOffsite = args.uploadOffsite !== false;
    if (wantOffsite && world?.engine === "restic" && copyResticToRemotes) {
      uploads = await copyResticToRemotes(ctx, world);
      if (uploadRemote) {
        // Also push the small sidecar so the remote is self-describing. A
        // remote is only "protected" if BOTH the chunks copied AND the sidecar
        // uploaded — a copy without the manifest can't restore config/metadata
        // after a host loss, so a sidecar failure downgrades that remote.
        const sidecarUploads = await uploadToRemotes(
          ctx,
          listRemotes(),
          uploadRemote,
          [{ localPath: manifestPath, fileName: manifestName }],
        );
        uploads = mergeUploadResults(uploads, sidecarUploads);
      }
    } else if (wantOffsite && uploadRemote) {
      const files: { localPath: string; fileName: string }[] = [];
      if (world) {
        files.push({
          localPath: `${opts.backupsDir}/${world.archiveName}`,
          fileName: world.archiveName,
        });
      }
      files.push({ localPath: manifestPath, fileName: manifestName });
      uploads = await uploadToRemotes(ctx, listRemotes(), uploadRemote, files);
    }
    if (uploads.length > 0) {
      manifest.uploads = uploads;
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    }

    // Local retention: apply the keep-last + GFS tiers, prune the rest. Runs
    // after upload so a snapshot is never pruned before it is offsite. The
    // just-created snapshot is newest, so it is always kept.
    const policy = getRetentionPolicy();
    if (!retentionPolicyIsEmpty(policy) && kind === "full") {
      ctx.phase("pruning", 0.98);
      const deleted = await pruneBackups(
        opts.backupsDir,
        policy,
        forgetResticWorlds,
      );
      ctx.log(
        "info",
        deleted.length > 0
          ? `retention: pruned ${deleted.length} snapshot(s) outside the policy`
          : "retention: nothing to prune within the policy",
      );
    }

    if (announceConfig.enabled && kind === "full") {
      await announce(announceConfig.finishMessage);
    }

    ctx.log("info", `snapshot ${id} complete`);
    return manifest;
  };
}

// ---------------------------------------------------------------------
// Offsite sync — decoupled from the local snapshot cadence
// ---------------------------------------------------------------------

export type OffsiteSyncHandlerOptions = {
  backupsDir: string;
  // Configured remotes; only enabled ones are pushed to / pruned.
  listRemotes: () => BackupRemote[];
  // Copies a snapshot's restic world to every enabled remote (chunk-level, so
  // only the delta the destination lacks ships). Returns per-remote outcomes.
  copyResticToRemotes: (
    ctx: OperationContext,
    world: SnapshotWorld,
  ) => Promise<RemoteUploadResult[]>;
  // Uploads the manifest sidecar so a remote is self-describing. Omitted ⇒ the
  // sidecar is not pushed (the chunks still copy).
  uploadRemote?: BackupRemoteUploader;
  // Prunes each enabled remote to the retention policy, honoring the passed-in
  // exempt beacon ids (pinned + safety). Omitted ⇒ remotes keep everything.
  forgetRemotes?: (
    policy: RetentionPolicy,
    exemptBeaconIds: ReadonlySet<string>,
  ) => Promise<void>;
  // The shared retention policy (also governs the local repo). Omitted ⇒ keep all.
  getRetentionPolicy?: () => RetentionPolicy;
};

// Merge fresh per-remote upload outcomes into a manifest's existing list: a
// fresh result replaces any prior result for the same remote; others persist.
function upsertUploads(
  existing: RemoteUploadResult[],
  fresh: RemoteUploadResult[],
): RemoteUploadResult[] {
  const byId = new Map(existing.map((u) => [u.remoteId, u]));
  for (const u of fresh) byId.set(u.remoteId, u);
  return [...byId.values()];
}

// The `snapshot.offsiteSync` operation. Runs on the offsite clock
// (`backup.offsite`), decoupled from the local cadence — so snapshotting every
// 15 minutes locally can still push offsite only hourly/daily.
//
// It mirrors the NEWEST full snapshot (the latest restore point) to the enabled
// remotes — restic snapshots via chunk-level `restic copy`, tar snapshots via a
// whole-file upload — then prunes the restic remotes to the shared retention
// policy. Copying only the newest — not every intermediate snapshot — is the
// point of decoupling: the remote holds periodic restore points, and for restic
// that newest copy already carries full world state thanks to dedup. Older
// un-synced local snapshots are deliberately not back-filled offsite.
export function makeOffsiteSyncHandler(
  opts: OffsiteSyncHandlerOptions,
): OperationHandler {
  const getRetentionPolicy =
    opts.getRetentionPolicy ??
    (() => ({
      keepLast: 0,
      keepHourly: 0,
      keepDaily: 0,
      keepWeekly: 0,
      keepMonthly: 0,
    }));

  return async (ctx) => {
    const enabled = opts.listRemotes().filter((r) => r.enabled);
    if (enabled.length === 0) {
      ctx.log("info", "offsite sync: no enabled remotes — nothing to do");
      return { synced: false, snapshotId: null };
    }

    ctx.phase("scanning", 0.1);
    const listings = await listSnapshots(opts.backupsDir); // newest-first

    // The newest full snapshot we can actually mirror is the latest restore
    // point: a restic snapshot (copied chunk-level) or a tar snapshot whose
    // archive is still on disk (uploaded whole-file).
    const latest = listings.find((l) => {
      const w = l.manifest.world;
      if (l.manifest.kind !== "full" || !w) return false;
      return w.engine === "restic" ? !!w.resticSnapshotId : l.archivePresent;
    });
    const latestWorld = latest?.manifest.world ?? null;

    let syncedSnapshotId: string | null = null;
    if (!latest || !latestWorld) {
      ctx.log("info", "offsite sync: no snapshot to copy yet");
    } else {
      const okRemotes = new Set(
        latest.manifest.uploads.filter((u) => u.ok).map((u) => u.remoteId),
      );
      const missing = enabled.filter((r) => !okRemotes.has(r.id));
      if (missing.length === 0) {
        ctx.log(
          "info",
          `offsite sync: latest snapshot ${latest.manifest.id} already on every enabled remote`,
        );
      } else {
        ctx.phase("uploading", 0.3);
        ctx.log(
          "info",
          `offsite sync: copying ${latest.manifest.id} to ${missing.length} remote(s)`,
        );
        const manifestName = snapshotManifestFileName(latest.manifest.id);
        const manifestPath = `${opts.backupsDir}/${manifestName}`;
        let uploads: RemoteUploadResult[];
        if (latestWorld.engine === "restic" && latestWorld.resticSnapshotId) {
          // restic: chunk-level copy + push the sidecar so the remote is
          // self-describing (a remote is only "protected" if both land).
          uploads = await opts.copyResticToRemotes(ctx, latestWorld);
          if (opts.uploadRemote) {
            const sidecar = await uploadToRemotes(
              ctx,
              opts.listRemotes(),
              opts.uploadRemote,
              [{ localPath: manifestPath, fileName: manifestName }],
            );
            uploads = mergeUploadResults(uploads, sidecar);
          }
        } else if (opts.uploadRemote) {
          // tar: whole-file upload of the archive + sidecar (no chunk dedup).
          uploads = await uploadToRemotes(
            ctx,
            opts.listRemotes(),
            opts.uploadRemote,
            [
              {
                localPath: `${opts.backupsDir}/${latestWorld.archiveName}`,
                fileName: latestWorld.archiveName,
              },
              { localPath: manifestPath, fileName: manifestName },
            ],
          );
        } else {
          uploads = [];
        }
        latest.manifest.uploads = upsertUploads(latest.manifest.uploads, uploads);
        await writeFile(
          manifestPath,
          JSON.stringify(latest.manifest, null, 2),
          "utf8",
        );
        if (uploads.some((u) => u.ok)) syncedSnapshotId = latest.manifest.id;
      }
    }

    // Prune the restic remotes to the same retention policy so an offsite
    // bucket never grows unbounded. Pinned + safety snapshots are exempt (same
    // as local). Best-effort: a remote hiccup must not fail the op. (Tar
    // whole-file uploads aren't pruned here — same as the legacy uploader.)
    const policy = getRetentionPolicy();
    if (opts.forgetRemotes && !retentionPolicyIsEmpty(policy)) {
      ctx.phase("pruning", 0.85);
      const exempt = new Set(
        listings
          .filter(
            (l) => l.manifest.pinned || isSafetyTrigger(l.manifest.trigger),
          )
          .map((l) => l.manifest.id),
      );
      try {
        await opts.forgetRemotes(policy, exempt);
        ctx.log("info", "offsite retention applied to remotes");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log("warn", `offsite retention failed (remotes kept as-is): ${msg}`);
      }
    }

    ctx.log(
      "info",
      syncedSnapshotId
        ? `offsite sync complete: ${syncedSnapshotId} copied`
        : "offsite sync complete: nothing new to copy",
    );
    return { synced: syncedSnapshotId !== null, snapshotId: syncedSnapshotId };
  };
}


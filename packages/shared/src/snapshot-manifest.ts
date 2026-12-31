// Snapshot manifest: the config facet of a Beacon snapshot.
//
// A snapshot is an immutable, restorable capture of the server with two
// facets:
//
//   - config: loader, MC version, managed env, the pinned mod list.
//     Tiny. Always captured. Lives in this manifest.
//   - world : `data/world/` + `data/config/`. Heavy. Optional. Stored by
//     one of two engines:
//       - "restic" (default for new snapshots): deduplicated + incremental
//         in a restic repository under `BACKUPS_DIR`. `world.resticSnapshotId`
//         points at the repo snapshot. Only changed chunks are stored/uploaded.
//       - "tar"    (legacy): a single `<id>.data.tar.gz` sibling archive.
//         Still read + restorable so no historical backup is orphaned.
//
// The manifest is always written as a `<id>.snapshot.json` sidecar. The
// filesystem (sidecars + the restic repo) is the source of truth; the
// `snapshots` SQLite table is a rebuildable index over it.
//
// Dependency-light (zod only) so both the web bundle and admin-rpc can
// import it.

import { z } from "zod";

import {
  DEFAULT_MOD_PROVIDER,
  MOD_PROVIDER_IDS,
} from "./mod-provider.js";

// Bump when the manifest shape changes incompatibly. Readers tolerate any
// version >= 1; v2 added the engine-discriminated world facet plus the
// integrity/delta fields; v3 added the world's real on-disk version
// (dataVersion/versionName, read from level.dat at capture). New fields are
// optional + defaulted so a v1/v2 sidecar still parses and an older reader
// ignores what it doesn't know.
export const SNAPSHOT_MANIFEST_SCHEMA_VERSION = 3;

// A snapshot either carries a world (`full`) or is config-only
// (`config`): instant to take, a reusable "server recipe".
export const SNAPSHOT_KINDS = ["full", "config"] as const;
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number];

// How the world facet's bytes are stored. New snapshots use "restic"
// (dedup + incremental); "tar" is the legacy single-archive engine, kept
// readable for restore.
export const SNAPSHOT_ENGINES = ["restic", "tar"] as const;
export type SnapshotEngineKind = (typeof SNAPSHOT_ENGINES)[number];

// Why the snapshot was taken. `pre-*` triggers are automatic safety
// captures and are exempt from retention pruning (see `isSafetyTrigger`).
export const SNAPSHOT_TRIGGERS = [
  "manual",
  "scheduled",
  "pre-restore",
  "pre-loader-switch",
  "pre-version-change",
  "pre-mods-apply",
  "pre-worlds-activate",
  "pre-loadout-activate",
  "pre-upgrade",
] as const;
export type SnapshotTrigger = (typeof SNAPSHOT_TRIGGERS)[number];

// Automatic safety captures taken right before a risky operation. Exempt
// from retention pruning: they are the deliberate undo points. Centralized
// here so the pruner and the UI agree on the set (previously a hand-copied
// list in `pruneBackups`, which silently diverged when triggers were added).
export function isSafetyTrigger(trigger: SnapshotTrigger): boolean {
  return trigger.startsWith("pre-");
}

// The managed-env keys whose effective values are captured in a
// snapshot's `server.managedEnv`. On restore these are re-applied as
// managed overrides, so a snapshot is self-contained regardless of
// whether a value originally came from `.env` or a UI edit. Mirrors the
// `ALLOWED_ENV_KEYS` allowlist in `server-env-spec`: kept as its own
// list so a future restore-scope decision can narrow it without
// touching the settings allowlist.
export { ALLOWED_ENV_KEYS as SNAPSHOT_ENV_KEYS } from "./server-env-spec.js";

const snapshotModSchema = z.object({
  // Manifests written before the multi-provider seam carry no provider;
  // their mods were Modrinth by construction.
  provider: z.enum(MOD_PROVIDER_IDS).default(DEFAULT_MOD_PROVIDER),
  slug: z.string(),
  versionId: z.string().nullable(),
});

const snapshotServerSchema = z.object({
  // `ServerLoader` id, e.g. "paper" / "fabric". Display + restore use it.
  loaderId: z.string(),
  loaderLabel: z.string(),
  // itzg `VERSION`, e.g. "1.21.4". Null when no layer named one.
  mcVersion: z.string().nullable(),
  // Effective values for the managed-env allowlist keys present on the
  // running container. Re-applied as managed overrides on restore.
  managedEnv: z.record(z.string(), z.string()),
  // `MODRINTH_PROJECTS` parsed for display. The authoritative copy is
  // `managedEnv.MODRINTH_PROJECTS`.
  mods: z.array(snapshotModSchema),
});
export type SnapshotServerConfig = z.infer<typeof snapshotServerSchema>;

const snapshotWorldSchema = z.object({
  // Which engine holds the bytes. Absent ⇒ "tar" (legacy sidecars predate
  // the field), so old `<id>.data.tar.gz` snapshots still resolve correctly.
  engine: z.enum(SNAPSHOT_ENGINES).default("tar"),
  // The real level directory name: itzg honors `LEVEL`, so this is not
  // always "world". Restore extracts back into a directory of this name.
  levelName: z.string().refine(isSafeSnapshotRelativePath),
  // The tar engine's sibling archive name. Kept as a stable label for
  // restic snapshots too (no file exists at that path) so callers have one
  // name to show; presence is resolved per-engine by the store.
  archiveName: z.string().refine(isSafeSnapshotFileName),
  // `data/` subpaths captured: "world", "config", … Recorded so a future
  // version can broaden the set non-breakingly.
  archivePaths: z.array(z.string().refine(isSafeSnapshotRelativePath)),
  // Regenerable, non-save files this snapshot deliberately skipped (e.g. the
  // Distant Horizons LOD cache) as exclude globs. Informational — restore
  // brings back everything that WAS captured; this records what wasn't, so the
  // UI and diagnostics can be honest about it. Empty (and absent on legacy
  // sidecars) ⇒ a byte-for-byte capture.
  excludes: z.array(z.string()).default([]),
  // Logical size of the captured world (uncompressed bytes for restic, the
  // archive size for tar). The headline "how big is this snapshot" number.
  sizeBytes: z.number(),
  // restic engine only: the repository snapshot id the world restores from,
  // and the repo it lives in. Null for the tar engine.
  resticSnapshotId: z.string().nullable().default(null),
  repoId: z.string().nullable().default(null),
  // restic engine only: bytes actually added to the repo by this snapshot
  // (the incremental delta after dedup). Null when unknown / tar engine.
  // This is the number that makes the cost story visible in the UI.
  deltaBytes: z.number().nullable().default(null),
  // The world's *real* version, read from `level.dat` at capture (the same
  // signal the server checks on boot), independent of the container's `VERSION`
  // env — which can drift from the bytes on disk. `dataVersion` is the monotonic
  // numeric world-format id; `versionName` is the release string (e.g. "26.2").
  // Both null on legacy sidecars (pre-v3) and on worlds with no readable
  // level.dat. Used to pre-flight a restore (refuse booting a world on an older
  // server than wrote it) and to show the true world version in the UI.
  dataVersion: z.number().nullable().default(null),
  versionName: z.string().nullable().default(null),
});
export type SnapshotWorld = z.infer<typeof snapshotWorldSchema>;

// Result of the last integrity verification of this snapshot's world bytes
// (`restic check` for restic, a gzip test for tar). Null until verified.
export const SNAPSHOT_INTEGRITY_STATES = ["ok", "failed"] as const;
export type SnapshotIntegrityState = (typeof SNAPSHOT_INTEGRITY_STATES)[number];

const snapshotIntegritySchema = z.object({
  state: z.enum(SNAPSHOT_INTEGRITY_STATES),
  checkedAt: z.number(),
  detail: z.string().nullable().default(null),
});
export type SnapshotIntegrity = z.infer<typeof snapshotIntegritySchema>;

const snapshotUploadSchema = z.object({
  remoteId: z.string(),
  label: z.string(),
  ok: z.boolean(),
  message: z.string(),
});
export type SnapshotUpload = z.infer<typeof snapshotUploadSchema>;

export const snapshotManifestSchema = z.object({
  schemaVersion: z.number(),
  // `snap_<stamp>`: sorts lexically in chronological order.
  id: z.string().refine(isSafeSnapshotFileId),
  // Admin-editable label + note. Null until the admin sets one.
  name: z.string().nullable(),
  note: z.string().nullable(),
  kind: z.enum(SNAPSHOT_KINDS),
  trigger: z.enum(SNAPSHOT_TRIGGERS),
  // Pinned snapshots are exempt from retention pruning: the admin's
  // curated library of saved servers. Mutated in place on the sidecar.
  pinned: z.boolean(),
  createdAt: z.number(),
  createdByUserId: z.string().nullable(),
  operationId: z.string().nullable(),
  beaconVersion: z.string().nullable(),
  // The captured config facet. Always set.
  server: snapshotServerSchema,
  // Null ⇒ config-only snapshot, no world capture.
  world: snapshotWorldSchema.nullable(),
  // The last integrity-verification result for the world bytes. Null until
  // a `snapshot.verify` (or scheduled check) runs against it.
  integrity: snapshotIntegritySchema.nullable().default(null),
  uploads: z.array(snapshotUploadSchema),
}).superRefine((manifest, ctx) => {
  // The tar engine names its sibling archive after the snapshot id, so a
  // sidecar can never point at the wrong file. The restic engine keeps the
  // name only as a label (no file at that path), so it is exempt.
  if (
    manifest.world &&
    manifest.world.engine === "tar" &&
    manifest.world.archiveName !== snapshotArchiveFileName(manifest.id)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["world", "archiveName"],
      message: "snapshot archive name must match the snapshot id",
    });
  }
});
export type SnapshotManifest = z.infer<typeof snapshotManifestSchema>;

export function isSafeSnapshotFileId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(value) &&
    value !== "." &&
    value !== "..";
}

export function isSafeSnapshotFileName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 180 &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !value.includes("\0") &&
    value !== "." &&
    value !== ".."
  );
}

export function isSafeSnapshotRelativePath(value: string): boolean {
  if (
    value.length === 0 ||
    value.length > 240 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    return false;
  }
  return value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

export function snapshotManifestFileName(id: string): string {
  return `${id}.snapshot.json`;
}

export function snapshotArchiveFileName(id: string): string {
  return `${id}.data.tar.gz`;
}

// A snapshot id is a manifest sidecar or archive base name. Used by the
// reconciler to pair files on disk back to one snapshot.
export function isSnapshotManifestFile(name: string): boolean {
  return name.endsWith(".snapshot.json");
}

export function snapshotIdFromManifestFile(name: string): string {
  return name.slice(0, -".snapshot.json".length);
}

// Parses a manifest sidecar. Returns null on malformed JSON or a shape
// mismatch so a single corrupt sidecar can't break the whole listing.
export function parseSnapshotManifest(json: string): SnapshotManifest | null {
  try {
    const parsed = snapshotManifestSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

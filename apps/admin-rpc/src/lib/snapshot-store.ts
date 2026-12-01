// Snapshot store. The filesystem is the source of truth: each snapshot
// is a `<id>.snapshot.json` manifest sidecar (plus, for `full` snapshots,
// a `<id>.data.tar.gz` archive). There is no DB table — mutable metadata
// (`name`, `note`, `pinned`) lives in the sidecar.

import { writeFile } from "node:fs/promises";
import {
  snapshotManifestFileName,
  type SnapshotManifest,
} from "@beacon/shared/snapshot-manifest";
import {
  deleteSnapshotFiles,
  listSnapshots,
  type SnapshotListing,
} from "./backup.js";

export type { SnapshotListing } from "./backup.js";

export async function getSnapshot(
  backupsDir: string,
  id: string,
): Promise<SnapshotListing | null> {
  const all = await listSnapshots(backupsDir);
  return all.find((l) => l.manifest.id === id) ?? null;
}

// Persists a manifest to its `<id>.snapshot.json` sidecar. Writing the
// sidecar for a legacy snapshot adopts it into the modern format.
async function writeManifest(
  backupsDir: string,
  manifest: SnapshotManifest,
): Promise<void> {
  await writeFile(
    `${backupsDir}/${snapshotManifestFileName(manifest.id)}`,
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
}

export type SnapshotMutationResult =
  | { ok: true; manifest: SnapshotManifest }
  | { ok: false; reason: string };

// Sets the admin-editable name and/or note. Either field omitted is
// left unchanged; an empty string clears it.
export async function renameSnapshot(
  backupsDir: string,
  id: string,
  patch: { name?: string | null; note?: string | null },
): Promise<SnapshotMutationResult> {
  const listing = await getSnapshot(backupsDir, id);
  if (!listing) return { ok: false, reason: "This snapshot no longer exists." };
  const manifest: SnapshotManifest = {
    ...listing.manifest,
    name:
      patch.name === undefined
        ? listing.manifest.name
        : patch.name?.trim() || null,
    note:
      patch.note === undefined
        ? listing.manifest.note
        : patch.note?.trim() || null,
  };
  await writeManifest(backupsDir, manifest);
  return { ok: true, manifest };
}

// Pins / unpins a snapshot. Pinned snapshots survive retention pruning.
export async function setSnapshotPinned(
  backupsDir: string,
  id: string,
  pinned: boolean,
): Promise<SnapshotMutationResult> {
  const listing = await getSnapshot(backupsDir, id);
  if (!listing) return { ok: false, reason: "This snapshot no longer exists." };
  const manifest: SnapshotManifest = { ...listing.manifest, pinned };
  await writeManifest(backupsDir, manifest);
  return { ok: true, manifest };
}

// Deletes a snapshot's on-disk files (archive + sidecar). A pinned
// snapshot must be unpinned first: the caller enforces that so the UI
// can show a clear message. For a restic-engine snapshot, `forgetResticWorlds`
// also reclaims the repo space; omitting it leaves the bytes for a later prune.
export async function deleteSnapshot(
  backupsDir: string,
  id: string,
  forgetResticWorlds?: (
    worlds: {
      engine: string;
      repoId: string | null;
      resticSnapshotId: string | null;
    }[],
  ) => Promise<void>,
): Promise<SnapshotMutationResult> {
  const listing = await getSnapshot(backupsDir, id);
  if (!listing) return { ok: false, reason: "This snapshot no longer exists." };
  await deleteSnapshotFiles(backupsDir, listing.manifest);
  const world = listing.manifest.world;
  if (world?.engine === "restic" && forgetResticWorlds) {
    // Best-effort: the sidecar is already gone, so a repo hiccup just leaves
    // reclaimable bytes for the next prune rather than failing the delete.
    await forgetResticWorlds([world]).catch(() => {});
  }
  return { ok: true, manifest: listing.manifest };
}

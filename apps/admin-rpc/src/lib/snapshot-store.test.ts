import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  deleteSnapshot,
  getSnapshot,
  renameSnapshot,
  setSnapshotPinned,
} from "./snapshot-store.js";
import type { SnapshotManifest } from "@beacon/shared/snapshot-manifest";

function tmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "snap-store-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function seedManifest(
  dir: string,
  m: Partial<SnapshotManifest> & { id: string },
): void {
  const manifest: SnapshotManifest = {
    schemaVersion: 1,
    id: m.id,
    name: m.name ?? null,
    note: m.note ?? null,
    kind: m.kind ?? "config",
    trigger: m.trigger ?? "manual",
    pinned: m.pinned ?? false,
    createdAt: m.createdAt ?? 1000,
    createdByUserId: null,
    operationId: null,
    beaconVersion: null,
    server: m.server ?? {
      loaderId: "paper",
      loaderLabel: "Paper",
      mcVersion: "1.21.4",
      managedEnv: {},
      mods: [],
    },
    world: m.world ?? null,
    integrity: m.integrity ?? null,
    uploads: [],
  };
  writeFileSync(join(dir, `${m.id}.snapshot.json`), JSON.stringify(manifest));
}

test("getSnapshot returns null for an unknown id", async () => {
  const { dir, cleanup } = tmp();
  try {
    assert.equal(await getSnapshot(dir, "snap_nope"), null);
  } finally {
    cleanup();
  }
});

test("renameSnapshot sets name + note and persists to the sidecar", async () => {
  const { dir, cleanup } = tmp();
  try {
    seedManifest(dir, { id: "snap_a" });
    const result = await renameSnapshot(dir, "snap_a", {
      name: "Survival world",
      note: "before the nether update",
    });
    assert.ok(result.ok);
    assert.equal(result.manifest.name, "Survival world");
    assert.equal(result.manifest.note, "before the nether update");
    // Re-read from disk.
    const fresh = await getSnapshot(dir, "snap_a");
    assert.equal(fresh?.manifest.name, "Survival world");
  } finally {
    cleanup();
  }
});

test("renameSnapshot leaves an omitted field unchanged and clears on empty", async () => {
  const { dir, cleanup } = tmp();
  try {
    seedManifest(dir, { id: "snap_a", name: "Keep me", note: "old note" });
    const result = await renameSnapshot(dir, "snap_a", { note: "" });
    assert.ok(result.ok);
    assert.equal(result.manifest.name, "Keep me", "name untouched");
    assert.equal(result.manifest.note, null, "empty note cleared");
  } finally {
    cleanup();
  }
});


test("setSnapshotPinned toggles the pinned flag", async () => {
  const { dir, cleanup } = tmp();
  try {
    seedManifest(dir, { id: "snap_a" });
    assert.equal((await setSnapshotPinned(dir, "snap_a", true)).ok, true);
    assert.equal((await getSnapshot(dir, "snap_a"))?.manifest.pinned, true);
    await setSnapshotPinned(dir, "snap_a", false);
    assert.equal((await getSnapshot(dir, "snap_a"))?.manifest.pinned, false);
  } finally {
    cleanup();
  }
});

test("deleteSnapshot removes the snapshot's files", async () => {
  const { dir, cleanup } = tmp();
  try {
    seedManifest(dir, { id: "snap_a" });
    const result = await deleteSnapshot(dir, "snap_a");
    assert.ok(result.ok);
    assert.equal(await getSnapshot(dir, "snap_a"), null);
    assert.ok(!existsSync(join(dir, "snap_a.snapshot.json")));
  } finally {
    cleanup();
  }
});

test("mutations on a missing snapshot fail with a reason", async () => {
  const { dir, cleanup } = tmp();
  try {
    const r1 = await renameSnapshot(dir, "snap_gone", { name: "x" });
    const r2 = await setSnapshotPinned(dir, "snap_gone", true);
    const r3 = await deleteSnapshot(dir, "snap_gone");
    for (const r of [r1, r2, r3]) {
      assert.equal(r.ok, false);
      if (!r.ok) assert.match(r.reason, /no longer exists/);
    }
  } finally {
    cleanup();
  }
});

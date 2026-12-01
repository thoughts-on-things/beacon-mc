import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { getCustomModSource, saveCustomModSource } from "@beacon/shared/custom-mods-service";
import { snapshotManifestFileName } from "@beacon/shared/snapshot-manifest";

import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import { customModsRemove } from "./custom-mods.js";
import type { VerbContext } from "./registry.js";

function withEnv(): { db: DB; backupsDir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "custom-mods-verbs-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  const backupsDir = mkdtempSync(join(dir, "backups-"));
  const previous = process.env.BACKUPS_DIR;
  process.env.BACKUPS_DIR = backupsDir;
  return {
    db,
    backupsDir,
    cleanup: () => {
      if (previous === undefined) delete process.env.BACKUPS_DIR;
      else process.env.BACKUPS_DIR = previous;
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function ctx(db: DB): VerbContext {
  return {
    db,
    caller: { userId: "caller", role: "admin", status: "approved" },
    requestId: "test-request",
  };
}

function addSource(db: DB): void {
  saveCustomModSource(db, {
    id: "my-mod-abc123",
    name: "My Mod",
    spec: { kind: "url", url: "https://example.com/my-mod.jar" },
    credentialId: null,
    versions: [],
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
  });
}

test("a custom mod referenced only by a snapshot can't be removed", async () => {
  const { db, backupsDir, cleanup } = withEnv();
  try {
    addSource(db);
    const id = "snap_20261101T000000Z";
    writeFileSync(
      join(backupsDir, snapshotManifestFileName(id)),
      JSON.stringify({
        schemaVersion: 1,
        id,
        name: null,
        note: null,
        kind: "config",
        trigger: "manual",
        pinned: false,
        createdAt: 1,
        createdByUserId: null,
        operationId: null,
        beaconVersion: null,
        server: {
          loaderId: "fabric",
          loaderLabel: "Fabric",
          mcVersion: "26.3",
          managedEnv: { BEACON_CUSTOM_MODS: "my-mod-abc123:0123456789abcdef" },
          mods: [],
        },
        world: null,
        uploads: [],
      }),
    );
    await assert.rejects(
      customModsRemove.handler({ id: "my-mod-abc123" }, ctx(db)),
      /snapshot/,
    );
    assert.ok(getCustomModSource(db, "my-mod-abc123"));
  } finally {
    cleanup();
  }
});

test("an unreferenced custom mod is removed", async () => {
  const { db, cleanup } = withEnv();
  try {
    addSource(db);
    assert.deepEqual(
      await customModsRemove.handler({ id: "my-mod-abc123" }, ctx(db)),
      { removed: true },
    );
    assert.equal(getCustomModSource(db, "my-mod-abc123"), undefined);
  } finally {
    cleanup();
  }
});

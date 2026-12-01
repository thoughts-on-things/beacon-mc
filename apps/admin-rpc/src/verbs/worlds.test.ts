import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  addStagedWorld,
  getStagedWorld,
} from "@beacon/shared/worlds-service";
import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import type { VerbContext } from "./registry.js";
import { rename as renameWorld } from "./worlds.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-worlds-verb-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw
      // EPERM. retryDelay/maxRetries ride out any residual transient lock.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function ctx(db: DB): VerbContext {
  return {
    db,
    caller: {
      userId: "admin-1",
      role: "admin",
      status: "approved",
    },
    requestId: "req-1",
  };
}

test("worlds.rename rejects an unknown source world", async () => {
  const { db, cleanup } = withDb();
  try {
    await assert.rejects(
      () => renameWorld.handler({ from: "missing", to: "frontier" }, ctx(db)),
      /unknown world: 'missing'/,
    );
  } finally {
    cleanup();
  }
});

test("worlds.rename updates a staged world when the source exists", async () => {
  const { db, cleanup } = withDb();
  try {
    addStagedWorld(db, {
      name: "frontier",
      seed: null,
      levelType: "minecraft:normal",
      hardcore: false,
      generateStructures: true,
      generatorSettings: "",
      createdByUserId: "admin-1",
    });

    const result = await renameWorld.handler(
      { from: "frontier", to: "frontier_2" },
      ctx(db),
    );

    assert.deepEqual(result, { renamed: true });
    assert.equal(getStagedWorld(db, "frontier"), null);
    assert.equal(getStagedWorld(db, "frontier_2")?.name, "frontier_2");
  } finally {
    cleanup();
  }
});

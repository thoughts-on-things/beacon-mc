import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createOperation,
  finishOperation,
} from "@beacon/shared/operations-service";
import { user } from "@beacon/shared/db";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import type { VerbContext } from "./registry.js";
import { history } from "./mods.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-mods-history-test-"));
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
      userId: "caller",
      role: "admin",
      status: "approved",
    },
    requestId: "test-request",
  };
}

test("mods.history returns applies newest-first with parsed env, backup, and requester", async () => {
  const { db, cleanup } = withDb();
  try {
    db.insert(user).values({ id: "admin-1", name: "Luis" }).run();

    const op1 = createOperation(db, {
      kind: "mods.apply",
      requestedByUserId: "admin-1",
      requestId: "r1",
      args: { envValue: "vantage:v-aaa,luckperms:v-bbb", reason: "first apply" },
      now: () => new Date(1_000),
    });
    finishOperation(
      db,
      op1.id,
      {
        status: "succeeded",
        result: {
          backup: { fileName: "world-1.tar.gz", sizeBytes: 2048 },
          modrinthProjects: "vantage:v-aaa,luckperms:v-bbb",
        },
      },
      { now: () => new Date(5_000) },
    );

    const op2 = createOperation(db, {
      kind: "mods.apply",
      requestedByUserId: null,
      requestId: "r2",
      args: { envValue: "vantage:v-aaa", reason: "remove luckperms" },
      now: () => new Date(9_000),
    });
    finishOperation(
      db,
      op2.id,
      { status: "failed", errorMessage: "recreate failed" },
      { now: () => new Date(12_000) },
    );

    const result = await history.handler({}, ctx(db));
    assert.equal(result.applies.length, 2);

    // Newest first.
    const [failed, succeeded] = result.applies;
    assert.equal(failed!.operationId, op2.id);
    assert.equal(failed!.status, "failed");
    assert.equal(failed!.envValue, "vantage:v-aaa");
    assert.equal(failed!.entries.length, 1);
    assert.equal(failed!.entries[0]!.slug, "vantage");
    assert.equal(failed!.entries[0]!.versionId, "v-aaa");
    assert.equal(failed!.reason, "remove luckperms");
    // A null requester resolves to null, not a crash.
    assert.equal(failed!.requestedBy, null);
    // A failed apply never produced a backup result.
    assert.equal(failed!.backup, null);

    assert.equal(succeeded!.operationId, op1.id);
    assert.equal(succeeded!.status, "succeeded");
    assert.equal(succeeded!.entries.length, 2);
    assert.equal(succeeded!.requestedBy, "Luis");
    assert.deepEqual(succeeded!.backup, {
      fileName: "world-1.tar.gz",
      sizeBytes: 2048,
    });
    assert.equal(succeeded!.endedAt, 5_000);
  } finally {
    cleanup();
  }
});

test("mods.history ignores non-mods operations and honours the limit", async () => {
  const { db, cleanup } = withDb();
  try {
    createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: "lr",
      args: { reason: "unrelated" },
      now: () => new Date(1_000),
    });
    for (let i = 0; i < 4; i += 1) {
      createOperation(db, {
        kind: "mods.apply",
        requestedByUserId: null,
        requestId: `m${i}`,
        args: { envValue: `mod-${i}` },
        now: () => new Date(2_000 + i),
      });
    }

    const limited = await history.handler({ limit: 2 }, ctx(db));
    assert.equal(limited.applies.length, 2);
    // Every returned row is a mods apply, and the limit takes the newest.
    assert.equal(limited.applies[0]!.envValue, "mod-3");
    assert.equal(limited.applies[1]!.envValue, "mod-2");

    const all = await history.handler({}, ctx(db));
    assert.equal(all.applies.length, 4);
  } finally {
    cleanup();
  }
});

test("mods.history tolerates an apply with no env value", async () => {
  const { db, cleanup } = withDb();
  try {
    const op = createOperation(db, {
      kind: "mods.apply",
      requestedByUserId: null,
      requestId: "empty",
      args: { reason: "clear all mods" },
      now: () => new Date(1_000),
    });
    finishOperation(db, op.id, { status: "succeeded", result: {} });

    const result = await history.handler({}, ctx(db));
    assert.equal(result.applies.length, 1);
    assert.equal(result.applies[0]!.envValue, "");
    assert.deepEqual(result.applies[0]!.entries, []);
    assert.equal(result.applies[0]!.backup, null);
  } finally {
    cleanup();
  }
});

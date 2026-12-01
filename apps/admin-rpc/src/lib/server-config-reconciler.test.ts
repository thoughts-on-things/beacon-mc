import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { setManagedEnv } from "@beacon/shared/managed-env-service";

import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import type { EnqueueResult } from "./operations-executor.js";
import {
  reconcileServerConfigOnce,
  type ServerConfigReconcilerDeps,
} from "./server-config-reconciler.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-server-config-reconciler-test-"));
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

// A deps factory whose defaults make the happy path "no drift": one applied
// key, a live container running exactly that. Override per test.
function makeDeps(
  over: Partial<ServerConfigReconcilerDeps> & {
    enqueued?: { calls: number };
  } = {},
): ServerConfigReconcilerDeps {
  const enqueued = over.enqueued ?? { calls: 0 };
  return {
    db: undefined as unknown as DB, // unused: getLastApplied is injected below
    isUpgradeActive: over.isUpgradeActive ?? (() => false),
    getLastApplied: over.getLastApplied ?? (() => ({ TYPE: "FABRIC" })),
    inspectContainer:
      over.inspectContainer ??
      (async () => ({ running: true, managed: true, env: { TYPE: "FABRIC" } })),
    enqueueReconcile:
      over.enqueueReconcile ??
      (() => {
        enqueued.calls += 1;
        return { id: "op-1", alreadyRunning: false } satisfies EnqueueResult;
      }),
    now: over.now ?? (() => new Date(0)),
    log: over.log ?? (() => {}),
  };
}

test("defers while a host upgrade is active (lifecycle ops paused)", async () => {
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({
      enqueued,
      isUpgradeActive: () => true,
      // Even with drift present, an active upgrade must short-circuit first.
      inspectContainer: async () => ({ running: true, managed: false, env: { TYPE: "PAPER" } }),
    }),
  );
  assert.equal(r.action, "skipped-upgrade");
  assert.equal(enqueued.calls, 0);
});

test("no baseline (cache empty) → nothing to converge to", async () => {
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({
      enqueued,
      getLastApplied: () => ({}),
      inspectContainer: async () => ({ running: true, managed: false, env: { TYPE: "PAPER" } }),
    }),
  );
  assert.equal(r.action, "skipped-no-baseline");
  assert.equal(enqueued.calls, 0);
});

test("missing container is never materialized by the background loop", async () => {
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({ enqueued, inspectContainer: async () => null }),
  );
  assert.equal(r.action, "skipped-missing");
  assert.equal(enqueued.calls, 0);
});

test("a stopped server is never auto-started", async () => {
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({
      enqueued,
      inspectContainer: async () => ({ running: false, managed: false, env: { TYPE: "PAPER" } }),
    }),
  );
  assert.equal(r.action, "skipped-stopped");
  assert.equal(enqueued.calls, 0);
});

test("an empty env read is treated as unknown, not as total drift", async () => {
  // A running container reporting no env is a bad/raced inspect — bouncing on
  // it would interpret every applied key as 'reverted'.
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({
      enqueued,
      inspectContainer: async () => ({ running: true, managed: false, env: {} }),
    }),
  );
  assert.equal(r.action, "skipped-missing");
  assert.equal(enqueued.calls, 0);
});

test("in sync: live container matches the applied cache → no recreate", async () => {
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({
      enqueued,
      getLastApplied: () => ({ TYPE: "FABRIC", MOTD: "Hi", LEVEL: "world" }),
      // Unset LEVEL == default world; MODRINTH order-insensitive — both in sync.
      inspectContainer: async () => ({
        running: true,
        managed: true,
        env: { TYPE: "FABRIC", MOTD: "Hi" },
      }),
    }),
  );
  assert.equal(r.action, "in-sync");
  assert.deepEqual(r.driftKeys, []);
  assert.equal(enqueued.calls, 0);
});

test("out-of-band revert (container reverted to .env) enqueues a self-heal", async () => {
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({
      enqueued,
      getLastApplied: () => ({ TYPE: "FABRIC", MOTD: "Survival", MAX_PLAYERS: "8" }),
      // The classic upgrade revert: compose recreated it from .env defaults.
      inspectContainer: async () => ({
        running: true,
        managed: false,
        env: { TYPE: "PAPER", MOTD: "Minecraft Server", MAX_PLAYERS: "20" },
      }),
    }),
  );
  assert.equal(r.action, "reconcile-enqueued");
  assert.deepEqual(r.driftKeys, ["MAX_PLAYERS", "MOTD", "TYPE"]);
  assert.equal(enqueued.calls, 1);
});

test("a lost managed label heals even when the comparable env still matches", async () => {
  // The classic miss: a compose revert dropped the label but the comparable
  // env is unchanged — an image-only loadout (BEACON_JAVA_VERSION, invisible to
  // the env diff), a modConfig-only loadout, or one matching the .env seed.
  // Env drift is empty, yet we must still re-stamp the label, or the CLI keeps
  // treating the container as unmanaged and a later plain `up` reverts it again.
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({
      enqueued,
      getLastApplied: () => ({ TYPE: "FABRIC", MOTD: "Survival" }),
      inspectContainer: async () => ({
        running: true,
        managed: false,
        env: { TYPE: "FABRIC", MOTD: "Survival" },
      }),
    }),
  );
  assert.equal(r.action, "reconcile-enqueued");
  assert.deepEqual(r.driftKeys, []); // no env drift — label-only
  assert.equal(enqueued.calls, 1);
});

test("a label-bearing, in-sync container is left alone", async () => {
  // Same env, but the label is present (a normally-managed container): no heal.
  const enqueued = { calls: 0 };
  const r = await reconcileServerConfigOnce(
    makeDeps({
      enqueued,
      getLastApplied: () => ({ TYPE: "FABRIC", MOTD: "Survival" }),
      inspectContainer: async () => ({
        running: true,
        managed: true,
        env: { TYPE: "FABRIC", MOTD: "Survival" },
      }),
    }),
  );
  assert.equal(r.action, "in-sync");
  assert.equal(enqueued.calls, 0);
});

test("an operator op already running defers the heal to a later tick", async () => {
  const r = await reconcileServerConfigOnce(
    makeDeps({
      getLastApplied: () => ({ TYPE: "FABRIC" }),
      inspectContainer: async () => ({ running: true, managed: false, env: { TYPE: "PAPER" } }),
      enqueueReconcile: () =>
        ({
          id: "running-op",
          alreadyRunning: true,
          runningOp: {},
        }) as unknown as EnqueueResult,
    }),
  );
  assert.equal(r.action, "skipped-op-running");
  assert.deepEqual(r.driftKeys, ["TYPE"]);
});

test("an enqueue that throws (upgrade won the race) defers cleanly", async () => {
  const r = await reconcileServerConfigOnce(
    makeDeps({
      getLastApplied: () => ({ TYPE: "FABRIC" }),
      inspectContainer: async () => ({ running: true, managed: false, env: { TYPE: "PAPER" } }),
      enqueueReconcile: () => {
        throw new Error("A Beacon upgrade is in progress; lifecycle operations are paused");
      },
    }),
  );
  assert.equal(r.action, "skipped-upgrade");
});

test("the default baseline reads the mc.managedEnv cache", async () => {
  const { db, cleanup } = withDb();
  try {
    setManagedEnv(db, { TYPE: "FABRIC", MOTD: "Applied" });
    const enqueued = { calls: 0 };
    // No getLastApplied override → exercises getManagedEnv(db). Live reverted.
    const r = await reconcileServerConfigOnce({
      db,
      isUpgradeActive: () => false,
      inspectContainer: async () => ({
        running: true,
        managed: false,
        env: { TYPE: "PAPER", MOTD: "Minecraft Server" },
      }),
      enqueueReconcile: () => {
        enqueued.calls += 1;
        return { id: "op-x", alreadyRunning: false };
      },
      now: () => new Date(0),
      log: () => {},
    });
    assert.equal(r.action, "reconcile-enqueued");
    assert.deepEqual(r.driftKeys, ["MOTD", "TYPE"]);
    assert.equal(enqueued.calls, 1);
  } finally {
    cleanup();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BACKUP_AUTO_JOB,
  BACKUP_OFFSITE_JOB,
  DEFAULT_BACKUP_SCHEDULE,
  recordBackupJobRun,
  setBackupSchedule,
} from "@beacon/shared/backup-policy-service";

import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import {
  setExecutor,
  _resetExecutorForTests,
} from "./operations-executor-singleton.js";
import type { OperationsExecutor } from "./operations-executor.js";
import { runScheduledBackupTick } from "./backup-scheduler.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "backup-scheduler-"));
  runMigrations(join(dir, "db.sqlite"));
  const db = createDb(join(dir, "db.sqlite"));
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

type Enqueued = { kind: string; args: Record<string, unknown> };

// A fake executor that records enqueue calls instead of running operations.
function fakeExecutor(): { calls: Enqueued[]; exec: OperationsExecutor } {
  const calls: Enqueued[] = [];
  let n = 0;
  const exec = {
    enqueue(kind: string, args: Record<string, unknown>) {
      calls.push({ kind, args });
      n += 1;
      return { id: `op_${n}`, alreadyRunning: false };
    },
  } as unknown as OperationsExecutor;
  return { calls, exec };
}

// A fake executor modelling the real serial executor: once an op is enqueued it
// is "running" (busy) and further enqueues return alreadyRunning until the op
// finishes. `finishOp` frees it.
function serialFakeExecutor(): {
  calls: { kind: string; ok: boolean }[];
  finishOp: () => void;
  exec: OperationsExecutor;
} {
  const calls: { kind: string; ok: boolean }[] = [];
  let busy = false;
  let n = 0;
  const exec = {
    enqueue(kind: string) {
      if (busy) {
        calls.push({ kind, ok: false });
        return { id: "", alreadyRunning: true };
      }
      busy = true;
      n += 1;
      calls.push({ kind, ok: true });
      return { id: `op_${n}`, alreadyRunning: false };
    },
  } as unknown as OperationsExecutor;
  return { calls, finishOp: () => (busy = false), exec };
}

const MIN = 60 * 1000;
const base = Date.UTC(2026, 5, 10, 12, 0, 0);

test("scheduler enqueues a local snapshot with uploadOffsite:false on a 15m cadence", () => {
  const { db, cleanup } = withDb();
  _resetExecutorForTests();
  const { calls, exec } = fakeExecutor();
  setExecutor(exec);
  try {
    setBackupSchedule(db, {
      ...DEFAULT_BACKUP_SCHEDULE,
      enabled: true,
      frequency: "15m",
      offsiteEnabled: false,
    });
    // Pin both cursors so a known slot becomes due on the next tick.
    recordBackupJobRun(db, base, "armed", BACKUP_AUTO_JOB);
    recordBackupJobRun(db, base, "armed", BACKUP_OFFSITE_JOB);

    runScheduledBackupTick(db, base + 16 * MIN); // the 12:15 slot is now due

    assert.equal(calls.length, 1, "exactly one operation enqueued");
    assert.equal(calls[0]!.kind, "snapshot.create");
    assert.equal(calls[0]!.args.trigger, "scheduled");
    assert.equal(
      calls[0]!.args.uploadOffsite,
      false,
      "scheduled local snapshots defer offsite to the offsite clock",
    );
  } finally {
    cleanup();
    _resetExecutorForTests();
  }
});

test("scheduler enqueues snapshot.offsiteSync when the offsite clock is due", () => {
  const { db, cleanup } = withDb();
  _resetExecutorForTests();
  const { calls, exec } = fakeExecutor();
  setExecutor(exec);
  try {
    setBackupSchedule(db, {
      ...DEFAULT_BACKUP_SCHEDULE,
      enabled: true,
      frequency: "15m",
      offsiteEnabled: true,
      offsiteFrequency: "hourly",
    });
    recordBackupJobRun(db, base, "armed", BACKUP_AUTO_JOB);
    recordBackupJobRun(db, base, "armed", BACKUP_OFFSITE_JOB);

    // 61 minutes on: the 12:15 local slot AND the 13:00 offsite slot are due.
    runScheduledBackupTick(db, base + 61 * MIN);

    const kinds = calls.map((c) => c.kind);
    assert.ok(
      kinds.includes("snapshot.create"),
      "local snapshot still enqueued",
    );
    assert.ok(
      kinds.includes("snapshot.offsiteSync"),
      "offsite sync enqueued on its own clock",
    );
  } finally {
    cleanup();
    _resetExecutorForTests();
  }
});

test("a same-slot offsite sync is retried, not starved, when the local snapshot holds the executor", () => {
  const { db, cleanup } = withDb();
  _resetExecutorForTests();
  const { calls, finishOp, exec } = serialFakeExecutor();
  setExecutor(exec);
  try {
    // Aligned cadences: local and offsite both come due on the same tick.
    setBackupSchedule(db, {
      ...DEFAULT_BACKUP_SCHEDULE,
      enabled: true,
      frequency: "15m",
      offsiteEnabled: true,
      offsiteFrequency: "15m",
    });
    recordBackupJobRun(db, base, "armed", BACKUP_AUTO_JOB);
    recordBackupJobRun(db, base, "armed", BACKUP_OFFSITE_JOB);

    // Tick 1: the local snapshot wins the serial executor; the offsite enqueue
    // returns alreadyRunning. The offsite cursor must NOT be consumed.
    runScheduledBackupTick(db, base + 16 * MIN);
    assert.deepEqual(
      calls.map((c) => `${c.kind}:${c.ok}`),
      ["snapshot.create:true", "snapshot.offsiteSync:false"],
    );

    finishOp(); // the local snapshot completes, freeing the executor

    // Tick 2: the offsite slot is still due (its cursor was left intact) and now
    // actually enqueues — it was not starved.
    runScheduledBackupTick(db, base + 17 * MIN);
    assert.ok(
      calls.some((c) => c.kind === "snapshot.offsiteSync" && c.ok),
      "offsite sync eventually enqueued after the local op freed the executor",
    );
  } finally {
    cleanup();
    _resetExecutorForTests();
  }
});

test("scheduler does not enqueue offsite work when offsite is disabled", () => {
  const { db, cleanup } = withDb();
  _resetExecutorForTests();
  const { calls, exec } = fakeExecutor();
  setExecutor(exec);
  try {
    setBackupSchedule(db, {
      ...DEFAULT_BACKUP_SCHEDULE,
      enabled: true,
      frequency: "hourly",
      offsiteEnabled: false,
    });
    recordBackupJobRun(db, base, "armed", BACKUP_AUTO_JOB);
    recordBackupJobRun(db, base, "armed", BACKUP_OFFSITE_JOB);

    runScheduledBackupTick(db, base + 61 * MIN);

    assert.deepEqual(
      calls.map((c) => c.kind),
      ["snapshot.create"],
      "no offsite sync when offsite is off",
    );
  } finally {
    cleanup();
    _resetExecutorForTests();
  }
});

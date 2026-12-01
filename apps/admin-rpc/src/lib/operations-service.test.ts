import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  appendOperationLog,
  cancelOperation,
  createOperation,
  finishOperation,
  findRunningOperation,
  getOperation,
  isTerminal,
  listOperationLog,
  listOperations,
  markRunningAsInterrupted,
  startOperation,
  updateOperationPhase,
} from "@beacon/shared/operations-service";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-ops-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw EPERM.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

test("createOperation seeds a queued row with the provided fields", () => {
  const { db, cleanup } = withDb();
  try {
    const op = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: "req-1",
      args: { reason: "post-config edit" },
    });
    assert.equal(op.status, "queued");
    assert.equal(op.phase, null);
    assert.equal(op.progress, null);
    assert.equal(op.argsJson, JSON.stringify({ reason: "post-config edit" }));
    assert.equal(op.startedAt, null);
    assert.equal(op.endedAt, null);

    const reread = getOperation(db, op.id);
    assert.ok(reread);
    assert.equal(reread.kind, "lifecycle.restart");
  } finally {
    cleanup();
  }
});

test("startOperation transitions queued → running atomically and is idempotent", () => {
  const { db, cleanup } = withDb();
  try {
    const op = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    const started = startOperation(db, op.id);
    assert.ok(started);
    assert.equal(started.status, "running");
    assert.ok(started.startedAt instanceof Date);

    // Second start on the same id is a no-op (already running).
    const second = startOperation(db, op.id);
    assert.equal(second, null);
  } finally {
    cleanup();
  }
});

test("appendOperationLog assigns monotonic per-operation seq numbers", () => {
  const { db, cleanup } = withDb();
  try {
    const a = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    const b = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    const a1 = appendOperationLog(db, a.id, { level: "info", message: "one" });
    const a2 = appendOperationLog(db, a.id, { level: "info", message: "two" });
    const b1 = appendOperationLog(db, b.id, { level: "info", message: "x" });
    assert.equal(a1.seq, 1);
    assert.equal(a2.seq, 2);
    assert.equal(b1.seq, 1);
  } finally {
    cleanup();
  }
});

test("listOperationLog returns entries in seq order and respects `since` cursor", () => {
  const { db, cleanup } = withDb();
  try {
    const op = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    for (let i = 0; i < 5; i++) {
      appendOperationLog(db, op.id, { level: "info", message: `m${i}` });
    }
    const all = listOperationLog(db, op.id);
    assert.deepEqual(all.map((e) => e.seq), [1, 2, 3, 4, 5]);
    const tail = listOperationLog(db, op.id, { since: 3 });
    assert.deepEqual(tail.map((e) => e.seq), [4, 5]);
  } finally {
    cleanup();
  }
});

test("finishOperation succeeded stamps endedAt + result and forces progress=1", () => {
  const { db, cleanup } = withDb();
  try {
    const op = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    startOperation(db, op.id);
    finishOperation(db, op.id, {
      status: "succeeded",
      result: { containerId: "abc123" },
    });
    const done = getOperation(db, op.id);
    assert.ok(done);
    assert.equal(done.status, "succeeded");
    assert.equal(done.phase, "done");
    assert.equal(done.progress, 1);
    assert.equal(done.resultJson, JSON.stringify({ containerId: "abc123" }));
    assert.ok(done.endedAt instanceof Date);
    assert.equal(isTerminal(done.status), true);
  } finally {
    cleanup();
  }
});

test("finishOperation failed records errorMessage and last phase", () => {
  const { db, cleanup } = withDb();
  try {
    const op = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    startOperation(db, op.id);
    updateOperationPhase(db, op.id, { phase: "waiting-healthcheck" });
    finishOperation(db, op.id, {
      status: "failed",
      errorMessage: "container exited 1 within 5s of restart",
    });
    const done = getOperation(db, op.id);
    assert.ok(done);
    assert.equal(done.status, "failed");
    // Failure preserves the last phase by default (caller can override).
    assert.equal(done.phase, "waiting-healthcheck");
    assert.equal(
      done.errorMessage,
      "container exited 1 within 5s of restart",
    );
  } finally {
    cleanup();
  }
});

test("cancelOperation marks a warning-phase operation canceled and logs it", () => {
  const { db, cleanup } = withDb();
  try {
    const op = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: { delaySeconds: 60 },
    });
    startOperation(db, op.id);
    updateOperationPhase(db, op.id, { phase: "warning", progress: 0.05 });

    const result = cancelOperation(db, op.id, {
      requirePhase: "warning",
      reason: "admin canceled maintenance",
    });

    assert.equal(result.canceled, true);
    if (!result.canceled) throw new Error("expected canceled");
    assert.equal(result.operation.status, "canceled");
    assert.equal(result.operation.phase, "canceled");
    assert.equal(result.operation.errorMessage, "admin canceled maintenance");
    assert.equal(isTerminal(result.operation.status), true);

    const log = listOperationLog(db, op.id);
    assert.equal(log.at(-1)?.level, "warn");
    assert.match(log.at(-1)?.message ?? "", /admin canceled maintenance/);
  } finally {
    cleanup();
  }
});

test("cancelOperation refuses once the disruptive phase has started", () => {
  const { db, cleanup } = withDb();
  try {
    const op = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: { delaySeconds: 60 },
    });
    startOperation(db, op.id);
    updateOperationPhase(db, op.id, { phase: "stopping", progress: 0.2 });

    const result = cancelOperation(db, op.id, {
      requirePhase: "warning",
    });

    assert.equal(result.canceled, false);
    if (result.canceled) throw new Error("expected refusal");
    assert.equal(result.reason, "not_cancelable");
    assert.equal(getOperation(db, op.id)?.status, "running");
  } finally {
    cleanup();
  }
});

test("markRunningAsInterrupted converts orphaned running rows to failed and logs", () => {
  const { db, cleanup } = withDb();
  try {
    const a = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    const b = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    startOperation(db, a.id);
    startOperation(db, b.id);
    const count = markRunningAsInterrupted(db);
    assert.equal(count, 2);
    const reread = getOperation(db, a.id);
    assert.ok(reread);
    assert.equal(reread.status, "failed");
    assert.equal(reread.errorMessage, "interrupted by admin-rpc restart");
    // An interruption log entry lands on each affected operation.
    const logA = listOperationLog(db, a.id);
    assert.equal(logA.length, 1);
    assert.equal(logA[0]?.level, "error");
  } finally {
    cleanup();
  }
});

test("findRunningOperation returns the singleton running row or null", () => {
  const { db, cleanup } = withDb();
  try {
    assert.equal(findRunningOperation(db), null);
    const a = createOperation(db, {
      kind: "lifecycle.restart",
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    startOperation(db, a.id);
    const running = findRunningOperation(db);
    assert.ok(running);
    assert.equal(running.id, a.id);
  } finally {
    cleanup();
  }
});

test("listOperations returns newest-first and respects the limit clamp", () => {
  const { db, cleanup } = withDb();
  try {
    for (let i = 0; i < 5; i++) {
      createOperation(db, {
        kind: "lifecycle.restart",
        requestedByUserId: null,
        requestId: null,
        args: { i },
        // Hand-set createdAt so we don't depend on timer resolution.
        now: () => new Date(1_700_000_000_000 + i * 1000),
      });
    }
    const ops = listOperations(db, { limit: 3 });
    assert.equal(ops.length, 3);
    // Newest first.
    assert.ok(ops[0]!.createdAt > ops[1]!.createdAt);
  } finally {
    cleanup();
  }
});

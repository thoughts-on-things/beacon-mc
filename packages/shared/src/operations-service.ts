// Operations runtime: persistence + read service for long-running admin
// tasks. Lives in shared so both admin-rpc (writer) and web (reader + SSE
// poller) can call the same code path against the same sqlite file.
//
// Status lifecycle:
//   queued → running → succeeded | failed
//
// Boot recovery: `markRunningAsInterrupted` is called by admin-rpc at
// startup to convert any orphaned `running` rows from a previous
// process into `failed` with a clear reason. Without this, a crashed
// restart op would show "running forever" in the UI.

import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  operations,
  operationLogEntries,
  type OperationKind,
  type OperationStatus,
} from "./db/index.js";
import * as schema from "./db/index.js";

export type OperationsDb = BetterSQLite3Database<typeof schema>;

export type Operation = {
  id: string;
  kind: OperationKind;
  status: OperationStatus;
  phase: string | null;
  progress: number | null;
  requestedByUserId: string | null;
  requestId: string | null;
  argsJson: string | null;
  resultJson: string | null;
  errorMessage: string | null;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
};

export type OperationLogEntry = {
  id: string;
  operationId: string;
  seq: number;
  ts: Date;
  level: "info" | "warn" | "error";
  message: string;
  phase: string | null;
};

const TERMINAL: ReadonlySet<OperationStatus> = new Set([
  "succeeded",
  "failed",
  "canceled",
]);

export function isTerminal(status: OperationStatus): boolean {
  return TERMINAL.has(status);
}

export function createOperation(
  db: OperationsDb,
  input: {
    kind: OperationKind;
    requestedByUserId: string | null;
    requestId: string | null;
    args: unknown;
    now?: () => Date;
  },
): Operation {
  const now = input.now ?? (() => new Date());
  const id = randomUUID();
  const createdAt = now();
  const argsJson = safeStringify(input.args);

  db.insert(operations)
    .values({
      id,
      kind: input.kind,
      status: "queued",
      phase: null,
      progress: null,
      requestedByUserId: input.requestedByUserId,
      requestId: input.requestId,
      argsJson,
      resultJson: null,
      errorMessage: null,
      createdAt,
      startedAt: null,
      endedAt: null,
    })
    .run();

  return {
    id,
    kind: input.kind,
    status: "queued",
    phase: null,
    progress: null,
    requestedByUserId: input.requestedByUserId,
    requestId: input.requestId,
    argsJson,
    resultJson: null,
    errorMessage: null,
    createdAt,
    startedAt: null,
    endedAt: null,
  };
}

export function getOperation(
  db: OperationsDb,
  id: string,
): Operation | null {
  const row = db
    .select()
    .from(operations)
    .where(eq(operations.id, id))
    .limit(1)
    .all()[0];
  return row ?? null;
}

export function listOperations(
  db: OperationsDb,
  options: { limit?: number; kind?: OperationKind } = {},
): Operation[] {
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 200);
  const where = options.kind ? eq(operations.kind, options.kind) : undefined;
  return db
    .select()
    .from(operations)
    .where(where)
    .orderBy(desc(operations.createdAt))
    .limit(limit)
    .all();
}

export function findRunningOperation(
  db: OperationsDb,
): Operation | null {
  const row = db
    .select()
    .from(operations)
    .where(eq(operations.status, "running"))
    .limit(1)
    .all()[0];
  return row ?? null;
}

export type CancelOperationResult =
  | { canceled: true; operation: Operation }
  | {
      canceled: false;
      operation: Operation | null;
      reason: "not_found" | "terminal" | "not_cancelable";
    };

export function cancelOperation(
  db: OperationsDb,
  id: string,
  options: {
    now?: () => Date;
    reason?: string;
    requirePhase?: string | null;
  } = {},
): CancelOperationResult {
  const before = getOperation(db, id);
  if (!before) {
    return { canceled: false, operation: null, reason: "not_found" };
  }
  if (isTerminal(before.status)) {
    return { canceled: false, operation: before, reason: "terminal" };
  }
  if (
    Object.prototype.hasOwnProperty.call(options, "requirePhase") &&
    before.phase !== (options.requirePhase ?? null)
  ) {
    return { canceled: false, operation: before, reason: "not_cancelable" };
  }

  const now = options.now ?? (() => new Date());
  const endedAt = now();
  const reason =
    (options.reason ?? "").trim().slice(0, 500) ||
    "canceled before the disruptive phase";

  db.update(operations)
    .set({
      status: "canceled",
      phase: "canceled",
      endedAt,
      errorMessage: reason,
    })
    .where(eq(operations.id, id))
    .run();
  appendOperationLog(db, id, {
    level: "warn",
    message: reason,
    phase: "canceled",
    now,
  });

  const operation = getOperation(db, id);
  if (!operation) {
    return { canceled: false, operation: null, reason: "not_found" };
  }
  return { canceled: true, operation };
}

// Atomically transitions a queued op to running. Returns the updated row
// or null if it wasn't queued anymore (e.g., raced with another worker).
export function startOperation(
  db: OperationsDb,
  id: string,
  options: { now?: () => Date } = {},
): Operation | null {
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  const before = getOperation(db, id);
  if (!before || before.status !== "queued") return null;
  db.update(operations)
    .set({ status: "running", startedAt, phase: null })
    .where(and(eq(operations.id, id), eq(operations.status, "queued")))
    .run();
  return getOperation(db, id);
}

export function updateOperationPhase(
  db: OperationsDb,
  id: string,
  patch: { phase?: string | null; progress?: number | null },
): void {
  const set: Record<string, unknown> = {};
  if (Object.prototype.hasOwnProperty.call(patch, "phase")) {
    set.phase = patch.phase ?? null;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "progress")) {
    set.progress = patch.progress ?? null;
  }
  if (Object.keys(set).length === 0) return;
  db.update(operations).set(set).where(eq(operations.id, id)).run();
}

export function finishOperation(
  db: OperationsDb,
  id: string,
  outcome:
    | { status: "succeeded"; result?: unknown; phase?: string | null }
    | { status: "failed"; errorMessage: string; phase?: string | null },
  options: { now?: () => Date } = {},
): void {
  const now = options.now ?? (() => new Date());
  const endedAt = now();
  if (outcome.status === "succeeded") {
    db.update(operations)
      .set({
        status: "succeeded",
        endedAt,
        progress: 1,
        phase: outcome.phase ?? "done",
        resultJson: outcome.result === undefined
          ? null
          : safeStringify(outcome.result),
        errorMessage: null,
      })
      .where(eq(operations.id, id))
      .run();
    return;
  }
  // Preserve the existing phase on failure unless the caller explicitly
  // overrides it. Knowing *which* phase died ("waiting-healthcheck") is
  // load-bearing for the postmortem UI.
  const failureSet: Record<string, unknown> = {
    status: "failed",
    endedAt,
    errorMessage: outcome.errorMessage.slice(0, 2000),
  };
  if (Object.prototype.hasOwnProperty.call(outcome, "phase")) {
    failureSet.phase = outcome.phase ?? null;
  }
  db.update(operations)
    .set(failureSet)
    .where(eq(operations.id, id))
    .run();
}

// Appends a log entry with the next monotonic seq. Wraps the lookup +
// insert in a transaction so two concurrent appends can't collide on the
// unique (operation_id, seq) index.
export function appendOperationLog(
  db: OperationsDb,
  operationId: string,
  entry: {
    level: "info" | "warn" | "error";
    message: string;
    phase?: string | null;
    now?: () => Date;
  },
): OperationLogEntry {
  const now = entry.now ?? (() => new Date());
  const ts = now();
  const id = randomUUID();
  let seq = 0;

  db.transaction((tx) => {
    const maxRow = tx
      .select({
        max: sql<number | null>`COALESCE(MAX(${operationLogEntries.seq}), 0)`,
      })
      .from(operationLogEntries)
      .where(eq(operationLogEntries.operationId, operationId))
      .all()[0];
    seq = (maxRow?.max ?? 0) + 1;
    tx.insert(operationLogEntries)
      .values({
        id,
        operationId,
        seq,
        ts,
        level: entry.level,
        message: entry.message.slice(0, 2000),
        phase: entry.phase ?? null,
      })
      .run();
  });

  return {
    id,
    operationId,
    seq,
    ts,
    level: entry.level,
    message: entry.message.slice(0, 2000),
    phase: entry.phase ?? null,
  };
}

export function listOperationLog(
  db: OperationsDb,
  operationId: string,
  options: { since?: number; limit?: number } = {},
): OperationLogEntry[] {
  const limit = Math.min(Math.max(options.limit ?? 500, 1), 2000);
  const where = options.since !== undefined
    ? and(
        eq(operationLogEntries.operationId, operationId),
        gt(operationLogEntries.seq, options.since),
      )
    : eq(operationLogEntries.operationId, operationId);
  const rows = db
    .select()
    .from(operationLogEntries)
    .where(where)
    .orderBy(operationLogEntries.seq)
    .limit(limit)
    .all();
  return rows.map((r) => ({
    ...r,
    level: r.level as "info" | "warn" | "error",
  }));
}

// Boot recovery. Marks any running rows as failed with a fixed reason.
// Returns count of affected rows so the caller can log.
export function markRunningAsInterrupted(
  db: OperationsDb,
  options: { now?: () => Date; reason?: string } = {},
): number {
  const now = options.now ?? (() => new Date());
  const reason = options.reason ?? "interrupted by admin-rpc restart";
  const stale = db
    .select({ id: operations.id })
    .from(operations)
    .where(eq(operations.status, "running"))
    .all();
  if (stale.length === 0) return 0;
  const endedAt = now();
  db.update(operations)
    .set({ status: "failed", errorMessage: reason, endedAt })
    .where(eq(operations.status, "running"))
    .run();
  for (const row of stale) {
    appendOperationLog(db, row.id, {
      level: "error",
      message: reason,
      now,
    });
  }
  return stale.length;
}

function safeStringify(value: unknown): string | null {
  if (value === undefined) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

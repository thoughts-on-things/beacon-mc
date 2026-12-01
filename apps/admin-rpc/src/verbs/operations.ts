import {
  getOperation,
  listOperations,
  listOperationLog,
  type Operation,
  type OperationLogEntry,
} from "@beacon/shared/operations-service";
import { defineVerb } from "./registry.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";

export const list = defineVerb("operations.list", async (args, ctx) => {
  const rows = listOperations(ctx.db, {
    limit: args.limit,
    kind: args.kind,
  });
  return { operations: rows.map(toWireOperation) };
});

export const get = defineVerb("operations.get", async (args, ctx) => {
  const op = getOperation(ctx.db, args.id);
  const log = listOperationLog(ctx.db, args.id, {
    since: args.since,
    limit: args.logLimit,
  });
  return {
    operation: op ? toWireOperation(op) : null,
    log: log.map(toWireLog),
  };
});

export const cancel = defineVerb("operations.cancel", async (args) => {
  const result = getExecutor().cancel(args.id, {
    reason: args.reason ?? "canceled by admin before the disruptive phase",
  });
  return {
    canceled: result.canceled,
    reason: result.canceled ? undefined : result.reason,
    operation: result.operation ? toWireOperation(result.operation) : null,
  };
});

function toWireOperation(op: Operation) {
  return {
    id: op.id,
    kind: op.kind,
    status: op.status,
    phase: op.phase,
    progress: op.progress,
    requestedByUserId: op.requestedByUserId,
    requestId: op.requestId,
    argsJson: op.argsJson,
    resultJson: op.resultJson,
    errorMessage: op.errorMessage,
    createdAt: op.createdAt.getTime(),
    startedAt: op.startedAt?.getTime() ?? null,
    endedAt: op.endedAt?.getTime() ?? null,
  };
}

function toWireLog(entry: OperationLogEntry) {
  return {
    id: entry.id,
    operationId: entry.operationId,
    seq: entry.seq,
    ts: entry.ts.getTime(),
    level: entry.level,
    message: entry.message,
    phase: entry.phase,
  };
}

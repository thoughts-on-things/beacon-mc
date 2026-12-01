import "server-only";
import {
  findRunningOperation,
  getOperation,
  isTerminal,
  listOperationLog,
  listOperations,
  type Operation,
  type OperationLogEntry,
} from "@beacon/shared/operations-service";
import type { OperationKind } from "@beacon/shared/db";
import { db } from "@/db/client";
import {
  operationKindLabel,
  operationPhaseLabel,
  type ServerMaintenance,
} from "@/lib/operation-labels";

export type { Operation, OperationLogEntry, ServerMaintenance };

export function listRecentOperations(options: { limit?: number; kind?: OperationKind } = {}) {
  return listOperations(db, options);
}

export function readOperation(id: string): Operation | null {
  return getOperation(db, id);
}

export function readOperationLog(id: string, options: { since?: number; limit?: number } = {}): OperationLogEntry[] {
  return listOperationLog(db, id, options);
}

export function readRunningOperation(): Operation | null {
  return findRunningOperation(db);
}

// Maintenance view of the currently-running operation, if any. The status
// pill uses this to render a calm "server is updating" state instead of a
// raw ECONNREFUSED when a recreate/restore briefly takes the container
// down.
export function getServerMaintenance(): ServerMaintenance | null {
  const op = findRunningOperation(db);
  if (!op) return null;
  return {
    operationId: op.id,
    kind: op.kind,
    kindLabel: operationKindLabel(op.kind),
    phase: op.phase,
    phaseLabel: operationPhaseLabel(op.phase),
    progress: op.progress,
    startedAt: op.startedAt ? op.startedAt.toISOString() : null,
  };
}

export { isTerminal };

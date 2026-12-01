import { randomUUID } from "node:crypto";
import { auditLog } from "@beacon/shared/db";
import type { DB } from "../db/client.js";

export type AuditWrite = {
  actorUserId: string | null;
  verb: string;
  argsJson: string | null;
  resultStatus: "ok" | "error";
  resultSummary: string | null;
  requestId: string | null;
};

export function writeAudit(db: DB, entry: AuditWrite): string {
  const id = randomUUID();
  db.insert(auditLog)
    .values({
      id,
      ts: new Date(),
      actorUserId: entry.actorUserId,
      verb: entry.verb,
      argsJson: entry.argsJson,
      resultStatus: entry.resultStatus,
      resultSummary: entry.resultSummary,
      requestId: entry.requestId,
    })
    .run();
  return id;
}

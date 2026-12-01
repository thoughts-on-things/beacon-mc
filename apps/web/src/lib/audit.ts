import "server-only";

import { randomUUID } from "node:crypto";
import { auditLog } from "@beacon/shared/db";
import { db } from "@/db/client";

type AuditStatus = "ok" | "error";

export function writeAudit(entry: {
  actorUserId: string;
  verb: string;
  args?: unknown;
  status: AuditStatus;
  summary?: string;
  requestId?: string;
}): string {
  const id = randomUUID();
  db.insert(auditLog)
    .values({
      id,
      actorUserId: entry.actorUserId,
      verb: entry.verb,
      argsJson: entry.args === undefined ? null : JSON.stringify(entry.args),
      resultStatus: entry.status,
      resultSummary: entry.summary ?? null,
      requestId: entry.requestId ?? randomUUID(),
      ts: new Date(),
    })
    .run();
  return id;
}

import "server-only";
import {
  latestConsoleSeq,
  listConsoleLog,
  tailConsoleLog,
  type ConsoleLogEntry,
} from "@beacon/shared/console-log-service";
import { db } from "@/db/client";

export type { ConsoleLogEntry };

// Wire shape sent to the client terminal (Date → epoch ms; drops actorUserId).
export type ConsoleLine = {
  seq: number;
  ts: number;
  source: ConsoleLogEntry["source"];
  level: ConsoleLogEntry["level"];
  actorName: string | null;
  message: string;
};

export function serializeConsoleLine(entry: ConsoleLogEntry): ConsoleLine {
  return {
    seq: entry.seq,
    ts: entry.ts.getTime(),
    source: entry.source,
    level: entry.level,
    actorName: entry.actorName,
    message: entry.message,
  };
}

export function readConsoleTail(limit = 300): ConsoleLine[] {
  return tailConsoleLog(db, { limit }).map(serializeConsoleLine);
}

export function readConsoleSince(since: number, limit = 1000): ConsoleLine[] {
  return listConsoleLog(db, { since, limit }).map(serializeConsoleLine);
}

export function readLatestConsoleSeq(): number {
  return latestConsoleSeq(db);
}

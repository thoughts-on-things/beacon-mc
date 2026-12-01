// Persistence + read service for the live operator console feed (`console_log`).
// Lives in shared so admin-rpc (the writer: the console tailer + the
// `console.execute` verb) and web (the reader + SSE poller) use the same code
// path against the same sqlite file — mirroring operations-service.

import { desc, gt, lte, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  consoleLog,
  type ConsoleLogLevel,
  type ConsoleLogSource,
} from "./db/index.js";
import * as schema from "./db/index.js";

export type ConsoleDb = BetterSQLite3Database<typeof schema>;

export type ConsoleLogEntry = {
  seq: number;
  ts: Date;
  source: ConsoleLogSource;
  level: ConsoleLogLevel;
  actorUserId: string | null;
  actorName: string | null;
  message: string;
};

// Hard cap on a stored line so a pathological RCON reply (a `data get` on a
// huge entity) can't bloat the feed. Long replies are truncated with a marker.
const MESSAGE_MAX = 8000;

export function clampConsoleMessage(message: string): string {
  if (message.length <= MESSAGE_MAX) return message;
  return `${message.slice(0, MESSAGE_MAX)}… (truncated)`;
}

export function appendConsoleLog(
  db: ConsoleDb,
  input: {
    source: ConsoleLogSource;
    message: string;
    level?: ConsoleLogLevel;
    actorUserId?: string | null;
    actorName?: string | null;
    now?: () => Date;
  },
): ConsoleLogEntry {
  const now = input.now ?? (() => new Date());
  const ts = now();
  const row = {
    ts,
    source: input.source,
    level: input.level ?? "info",
    actorUserId: input.actorUserId ?? null,
    actorName: input.actorName ?? null,
    message: clampConsoleMessage(input.message),
  };
  const inserted = db
    .insert(consoleLog)
    .values(row)
    .returning({ seq: consoleLog.seq })
    .get();
  return { seq: inserted.seq, ...row };
}

// Entries strictly after `since`, oldest-first, capped. The SSE stream calls
// this with the last seq it delivered.
export function listConsoleLog(
  db: ConsoleDb,
  options: { since?: number; limit?: number } = {},
): ConsoleLogEntry[] {
  const since = options.since ?? 0;
  const limit = Math.min(Math.max(options.limit ?? 500, 1), 2000);
  return db
    .select()
    .from(consoleLog)
    .where(gt(consoleLog.seq, since))
    .orderBy(consoleLog.seq)
    .limit(limit)
    .all()
    .map(toEntry);
}

// The most recent `limit` entries, returned oldest-first for direct rendering.
// Used for the initial page load (scrollback).
export function tailConsoleLog(
  db: ConsoleDb,
  options: { limit?: number } = {},
): ConsoleLogEntry[] {
  const limit = Math.min(Math.max(options.limit ?? 300, 1), 2000);
  const rows = db
    .select()
    .from(consoleLog)
    .orderBy(desc(consoleLog.seq))
    .limit(limit)
    .all()
    .map(toEntry);
  rows.reverse();
  return rows;
}

export function latestConsoleSeq(db: ConsoleDb): number {
  const row = db
    .select({ seq: sql<number>`COALESCE(MAX(${consoleLog.seq}), 0)` })
    .from(consoleLog)
    .get();
  return row?.seq ?? 0;
}

// Keep only the most recent `keep` rows. Called from the tailer so the feed
// stays bounded regardless of how chatty the server is.
export function pruneConsoleLog(db: ConsoleDb, keep: number): number {
  const latest = latestConsoleSeq(db);
  const cutoff = latest - keep;
  if (cutoff <= 0) return 0;
  const res = db.delete(consoleLog).where(lte(consoleLog.seq, cutoff)).run();
  return res.changes ?? 0;
}

function toEntry(row: typeof consoleLog.$inferSelect): ConsoleLogEntry {
  return {
    seq: row.seq,
    ts: row.ts,
    source: row.source,
    level: row.level,
    actorUserId: row.actorUserId,
    actorName: row.actorName,
    message: row.message,
  };
}

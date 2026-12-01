// Tails Paper's `logs/latest.log` and appends every line into the `console_log`
// feed for the live web console. Sibling to chat-ingest.ts and built on the
// same durability primitives, with two deliberate differences:
//
//   - It keeps *every* line (see console-line-parser.ts), not just chat shapes.
//   - On first run it seeds the cursor at end-of-file rather than 0: a live
//     console wants new output from now on, not a replay of the whole existing
//     log on boot. The `console_log` table itself (seq-based) is the durable
//     scrollback; it's pruned to a bounded tail each tick.
//
// Cursor reuses the `chat_ingest_cursor` table under a distinct id ("console"),
// so the two tailers track independent read positions over the same file.

import { promises as fs, openSync, readSync, closeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { chatIngestCursor, consoleLog, mcPlayerConnection } from "@beacon/shared/db";
import {
  clampConsoleMessage,
  pruneConsoleLog,
} from "@beacon/shared/console-log-service";
import type { DB } from "../db/client.js";
import {
  parseConnectionLine,
  parseConsoleLine,
  type ConnectionEvent,
} from "./console-line-parser.js";

const CURSOR_ID = "console";
const DEFAULT_POLL_INTERVAL_MS = 1000;
const READ_CHUNK_BYTES = 64 * 1024;
// Keep the live feed bounded regardless of how chatty the server is.
const RETENTION_ROWS = 5000;
// Bound the captured connection table too. Collapses by (user, ip), so this is
// only reached by churn from many distinct scanner names/addresses.
const CONNECTION_RETENTION_ROWS = 2000;

type CursorRow = typeof chatIngestCursor.$inferSelect;

export type ConsoleTickStats = {
  rotated: boolean;
  linesAppended: number;
  newOffset: number;
};

export type ConsoleTailer = {
  tick: () => Promise<ConsoleTickStats>;
  stop: () => void;
};

export type StartConsoleTailerOptions = {
  db: DB;
  filePath: string;
  pollIntervalMs?: number;
  onError?: (err: unknown) => void;
};

export function startConsoleTailer(
  opts: StartConsoleTailerOptions,
): ConsoleTailer {
  const interval = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let stopped = false;
  let running = false;

  const tick = (): Promise<ConsoleTickStats> => runTick(opts.db, opts.filePath);

  const loop = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await tick();
    } catch (err) {
      (opts.onError ?? defaultOnError)(err);
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(loop, interval);
    }
  };

  let timer: NodeJS.Timeout = setTimeout(loop, interval);
  return {
    tick,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

function defaultOnError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[console-tail] tick failed: ${msg}`);
}

export async function runTick(
  db: DB,
  filePath: string,
): Promise<ConsoleTickStats> {
  const cursor = loadCursor(db);

  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { rotated: false, linesAppended: 0, newOffset: cursor?.byteOffset ?? 0 };
    }
    throw err;
  }

  const inode = Number(stat.ino);

  // First run ever: seed at end-of-file so we stream new output from now on
  // instead of replaying the whole existing log.
  if (!cursor) {
    writeCursor(db, { filePath, inode, byteOffset: stat.size });
    return { rotated: false, linesAppended: 0, newOffset: stat.size };
  }

  // Rotation/restart detection, same rules as chat-ingest.
  let rotated =
    cursor.inode !== null &&
    (stat.size < cursor.byteOffset || inode !== cursor.inode);
  if (!rotated && cursor.inode !== null && cursor.byteOffset > 0) {
    rotated = !endsWithNewline(filePath, cursor.byteOffset);
  }
  const startOffset = rotated ? 0 : cursor.byteOffset;

  if (stat.size <= startOffset) {
    if (cursor.inode !== inode || cursor.filePath !== filePath) {
      writeCursor(db, { filePath, inode, byteOffset: startOffset });
    }
    return { rotated, linesAppended: 0, newOffset: startOffset };
  }

  const { bytes, completeOffset } = readChunk(filePath, startOffset, stat.size);

  const rows: { level: "info" | "warn" | "error"; message: string }[] = [];
  const conns: ConnectionEvent[] = [];
  let lineStart = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0x0a) continue;
    const line = bytes.subarray(lineStart, i).toString("utf8");
    lineStart = i + 1;
    // Capture the connecting IP from the RAW line, before the feed redacts it.
    const conn = parseConnectionLine(line);
    if (conn) conns.push(conn);
    const parsed = parseConsoleLine(line);
    if (parsed) rows.push({ level: parsed.level, message: parsed.message });
  }

  // Insert the batch + advance the cursor atomically so an interrupted tick
  // can't half-commit (re-ingesting lines on the next run).
  const now = new Date();
  db.transaction((tx) => {
    const txDb = tx as unknown as DB;
    for (const row of rows) {
      txDb
        .insert(consoleLog)
        .values({
          source: "server",
          level: row.level,
          message: clampConsoleMessage(row.message),
        })
        .run();
    }
    for (const conn of conns) {
      txDb
        .insert(mcPlayerConnection)
        .values({
          id: randomUUID(),
          mcUsername: conn.mcUsername,
          mcUsernameLower: conn.mcUsername.toLowerCase(),
          ip: conn.ip,
          firstSeenAt: now,
          lastSeenAt: now,
          seenCount: 1,
          lastEvent: conn.event,
        })
        .onConflictDoUpdate({
          target: [
            mcPlayerConnection.mcUsernameLower,
            mcPlayerConnection.ip,
          ],
          set: {
            mcUsername: conn.mcUsername,
            lastSeenAt: now,
            lastEvent: conn.event,
            seenCount: sql`${mcPlayerConnection.seenCount} + 1`,
          },
        })
        .run();
    }
    writeCursor(txDb, { filePath, inode, byteOffset: completeOffset });
  });

  if (rows.length > 0) pruneConsoleLog(db, RETENTION_ROWS);
  if (conns.length > 0) pruneConnections(db, CONNECTION_RETENTION_ROWS);

  return { rotated, linesAppended: rows.length, newOffset: completeOffset };
}

// Keep only the most-recently-seen connection rows. Bounds the table against a
// flood of distinct scanner names/addresses without losing recent activity.
function pruneConnections(db: DB, keep: number): void {
  db.run(sql`
    DELETE FROM mc_player_connection
    WHERE id NOT IN (
      SELECT id FROM mc_player_connection
      ORDER BY last_seen_at DESC
      LIMIT ${keep}
    )
  `);
}

function loadCursor(db: DB): CursorRow | undefined {
  return db
    .select()
    .from(chatIngestCursor)
    .where(eq(chatIngestCursor.id, CURSOR_ID))
    .get();
}

function writeCursor(
  db: DB,
  args: { filePath: string; inode: number; byteOffset: number },
): void {
  db.insert(chatIngestCursor)
    .values({
      id: CURSOR_ID,
      filePath: args.filePath,
      inode: args.inode,
      byteOffset: args.byteOffset,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: chatIngestCursor.id,
      set: {
        filePath: args.filePath,
        inode: args.inode,
        byteOffset: args.byteOffset,
        updatedAt: new Date(),
      },
    })
    .run();
}

function endsWithNewline(filePath: string, byteOffset: number): boolean {
  const buf = Buffer.alloc(1);
  const fd = openSync(filePath, "r");
  try {
    const got = readSync(fd, buf, 0, 1, byteOffset - 1);
    return got === 1 && buf[0] === 0x0a;
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}

function readChunk(
  filePath: string,
  startOffset: number,
  endOffset: number,
): { bytes: Buffer; completeOffset: number } {
  const length = Math.min(endOffset - startOffset, READ_CHUNK_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = openSync(filePath, "r");
  try {
    let totalRead = 0;
    while (totalRead < length) {
      const got = readSync(
        fd,
        buffer,
        totalRead,
        length - totalRead,
        startOffset + totalRead,
      );
      if (got === 0) break;
      totalRead += got;
    }
    const lastNewline = buffer.subarray(0, totalRead).lastIndexOf(0x0a);
    const completeBytes = lastNewline === -1 ? 0 : lastNewline + 1;
    return {
      bytes: buffer.subarray(0, completeBytes),
      completeOffset: startOffset + completeBytes,
    };
  } finally {
    closeSync(fd);
  }
}

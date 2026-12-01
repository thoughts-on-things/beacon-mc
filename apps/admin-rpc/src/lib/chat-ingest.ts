// Tails Paper's `logs/latest.log` and projects chat/system events into the
// `chat_messages` table.
//
// Durability story:
//   - One singleton row in `chat_ingest_cursor` records (filePath, inode,
//     byteOffset). Every tick advances it inside the same transaction that
//     inserts the parsed messages, so a crash mid-tick can't half-commit.
//   - Rotation detection: stat.size < storedOffset OR stat.ino !== storedInode
//     both imply the file we knew is gone; reset to byteOffset = 0.
//   - Partial-line trap: we read [storedOffset, stat.size), split on `\n`,
//     and only advance the cursor to *just past the last complete newline*.
//     A trailing fragment without a newline waits for the next tick.

import { promises as fs, openSync, readSync, closeSync } from "node:fs";
import { eq } from "drizzle-orm";
import {
  chatIngestCursor,
  chatMessages,
  type ChatSource,
} from "@beacon/shared/db";
import { insertActivityEvent } from "@beacon/shared/activity-service";
import type { DB } from "../db/client.js";
import { insertChatMessage, sanitizeChatBody } from "./chat.js";
import { parseLogLine, type ParsedChatEvent } from "./chat-ingest-parser.js";
import type { GameCommandDispatcher } from "./game-commands/index.js";

const CURSOR_ID = "latest";
const DEFAULT_POLL_INTERVAL_MS = 1000;
const READ_CHUNK_BYTES = 64 * 1024;

export type IngestTickStats = {
  rotated: boolean;
  bytesRead: number;
  linesParsed: number;
  messagesInserted: number;
  newOffset: number;
  commandsDispatched: number;
};

type CursorRow = typeof chatIngestCursor.$inferSelect;

export type ChatIngestor = {
  tick: () => Promise<IngestTickStats>;
  stop: () => void;
};

export type StartChatIngestorOptions = {
  db: DB;
  filePath: string;
  pollIntervalMs?: number;
  onError?: (err: unknown) => void;
  // When set, chat lines beginning with the active command prefix are diverted
  // from web chat and dispatched as in-game commands.
  commandRouter?: GameCommandDispatcher;
};

export function startChatIngestor(opts: StartChatIngestorOptions): ChatIngestor {
  const interval = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let stopped = false;
  let running = false;

  const tick = async (): Promise<IngestTickStats> => {
    return runTick(opts.db, opts.filePath, opts.commandRouter);
  };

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
  console.warn(`[chat-ingest] tick failed: ${msg}`);
}

// Test-friendly entrypoint: runs a single tick synchronously-ish and returns
// stats. The driver loop calls this too.
export async function runTick(
  db: DB,
  filePath: string,
  commandRouter?: GameCommandDispatcher,
): Promise<IngestTickStats> {
  const cursor = loadOrInitCursor(db, filePath);

  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return emptyStats(cursor.byteOffset);
    }
    throw err;
  }

  const inode = Number(stat.ino);
  // Rotation/restart detection:
  //   1. inode changed → file replaced (typical Paper rollover).
  //   2. size shrank below the cursor → in-place truncation.
  //   3. byte at storedOffset-1 isn't `\n` → file was truncated and then
  //      rewritten past our previous offset (size doesn't fall below the
  //      cursor in this case, so we need an explicit content check). We
  //      always advance the cursor only past complete newlines, so a
  //      mismatch here means the bytes underneath us changed.
  let rotated =
    cursor.inode !== null &&
    (stat.size < cursor.byteOffset || inode !== cursor.inode);
  if (!rotated && cursor.inode !== null && cursor.byteOffset > 0) {
    rotated = !endsWithNewline(filePath, cursor.byteOffset);
  }
  const startOffset = rotated ? 0 : cursor.byteOffset;

  if (stat.size <= startOffset) {
    // No new bytes: but inode may need recording (first run after file
    // creation). Persist the latest inode/size if anything drifted.
    if (cursor.inode !== inode || cursor.filePath !== filePath) {
      writeCursor(db, { filePath, inode, byteOffset: startOffset });
    }
    return { ...emptyStats(startOffset), rotated };
  }

  const { bytes, completeOffset } = readChunk(filePath, startOffset, stat.size);

  // When the command system is on, chat lines that begin with the active
  // prefix are diverted: they never become web-chat rows, and they're
  // dispatched as commands *after* the transaction commits (command effects do
  // RCON I/O, which must not run inside the sqlite transaction).
  const commandPrefix = commandRouter?.activePrefix() ?? null;

  // Walk newlines directly so we can record each line's exact start byte
  // offset in the file. The offset becomes part of the activity-event
  // dedupe key (`log:<inode>:<lineStart>`), making backfill idempotent.
  let linesParsed = 0;
  const events: ParsedEventWithOffset[] = [];
  const commandLines: Array<{ mcUsername: string; body: string }> = [];
  let lineStartInChunk = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0x0a) continue;
    const line = bytes.subarray(lineStartInChunk, i).toString("utf8");
    const parsed = parseLogLine(line);
    linesParsed++;
    if (parsed) {
      if (
        parsed.kind === "chat" &&
        commandPrefix &&
        parsed.body.startsWith(commandPrefix)
      ) {
        commandLines.push({ mcUsername: parsed.mcUsername, body: parsed.body });
      } else {
        events.push({ event: parsed, lineByteOffset: startOffset + lineStartInChunk });
      }
    }
    lineStartInChunk = i + 1;
  }

  let messagesInserted = 0;
  // Wrap chat inserts, activity inserts, and cursor update in one
  // transaction so an interrupted tick can't half-commit.
  db.transaction((tx) => {
    const txDb = tx as unknown as DB;
    for (const { event, lineByteOffset } of events) {
      try {
        insertEvent(txDb, event, { inode, lineByteOffset });
        messagesInserted++;
      } catch (err) {
        // Sanitization rejects empty/oversize bodies: log and move on rather
        // than poison the whole batch.
        console.warn(
          `[chat-ingest] skipping line: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    writeCursor(txDb, {
      filePath,
      inode,
      byteOffset: completeOffset,
    });
  });

  // Dispatch diverted command lines now that the cursor has advanced. Each is
  // isolated so one failing command can't abort the tick or block the rest.
  let commandsDispatched = 0;
  if (commandRouter) {
    for (const cmd of commandLines) {
      try {
        await commandRouter.dispatch(cmd);
        commandsDispatched++;
      } catch (err) {
        console.warn(
          `[game-commands] dispatch failed: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
  }

  return {
    rotated,
    bytesRead: completeOffset - startOffset,
    linesParsed,
    messagesInserted,
    newOffset: completeOffset,
    commandsDispatched,
  };
}

function emptyStats(offset: number): IngestTickStats {
  return {
    rotated: false,
    bytesRead: 0,
    linesParsed: 0,
    messagesInserted: 0,
    newOffset: offset,
    commandsDispatched: 0,
  };
}

type LogPosition = {
  inode: number;
  lineByteOffset: number;
};

type ParsedEventWithOffset = {
  event: ParsedChatEvent;
  lineByteOffset: number;
};

// One dedupe key per source-line so re-running over the same byte range
// produces zero new activity rows. Inode disambiguates rotated files; offset
// is unique within a file.
//
// Edge case worth knowing about: some non-Linux filesystems (FUSE, certain
// network mounts) can report `stat.ino === 0`. On those, every line collides
// on `log:0:<offset>`. The production deployment uses an ext4 bind mount
// (`./data:/mc-data`) where inodes are real, so this is observational only.
// If a future runtime returns 0, the chat ingester still functions: chat
// rows still insert: but activity rows from different log files would
// merge under the same prefix. Revisit by hashing path-fragment + offset
// if that ever applies.
function logDedupeKey(pos: LogPosition): string {
  return `log:${pos.inode}:${pos.lineByteOffset}`;
}

function insertEvent(db: DB, event: ParsedChatEvent, pos: LogPosition): void {
  // Player chat lines stay chat-only: they're conversation, not actions.
  // System lines (joins/leaves/deaths/broadcasts) go into both: the chat
  // table for the live room feed, and activity_events for structured
  // profile/leaderboard reads. Advancements are chat-only here; the
  // authoritative source for `advancement` activity rows is the
  // per-player advancement file scanner (handles backfill cleanly).
  switch (event.kind) {
    case "chat":
      insertChatMessage(db, {
        source: "mc",
        body: event.body,
        authorDisplayName: event.mcUsername,
        authorMcUsername: event.mcUsername,
      });
      return;
    case "broadcast":
      insertChatMessage(db, {
        source: "system",
        body: event.body,
        authorDisplayName: "Server",
        meta: { kind: "broadcast" },
      });
      insertActivityEvent(db, {
        kind: "broadcast",
        ts: new Date(),
        dedupeKey: logDedupeKey(pos),
        payload: { body: event.body },
      });
      return;
    case "join":
    case "leave":
      insertSystemEvent(db, {
        body: event.body,
        mcUsername: event.mcUsername,
        meta: { kind: event.kind, mcUsername: event.mcUsername },
      });
      insertActivityEvent(db, {
        kind: event.kind,
        ts: new Date(),
        dedupeKey: logDedupeKey(pos),
        mcUsername: event.mcUsername,
        payload: { body: event.body },
      });
      return;
    case "advancement":
      insertSystemEvent(db, {
        body: event.body,
        mcUsername: event.mcUsername,
        meta: {
          kind: "advancement",
          mcUsername: event.mcUsername,
          verb: event.verb,
          title: event.title,
        },
      });
      // No activity row: the advancement file scanner is authoritative for
      // `kind: "advancement"`. Keeps re-grants and pre-system unlocks
      // covered without double-counting against the live log.
      return;
    case "death":
      insertSystemEvent(db, {
        body: event.body,
        mcUsername: event.mcUsername,
        meta: { kind: "death", mcUsername: event.mcUsername, raw: event.body },
      });
      insertActivityEvent(db, {
        kind: "death",
        ts: new Date(),
        dedupeKey: logDedupeKey(pos),
        mcUsername: event.mcUsername,
        payload: { body: event.body },
      });
      return;
  }
}

function insertSystemEvent(
  db: DB,
  args: { body: string; mcUsername: string; meta: unknown },
): void {
  // Sanitization for system events is best-effort: most lines are short and
  // ASCII, but defensive normalization keeps the column free of control codes.
  const body = sanitizeChatBody(args.body);
  insertChatMessage(db, {
    source: "system" as ChatSource,
    body,
    authorDisplayName: args.mcUsername,
    authorMcUsername: args.mcUsername,
    meta: args.meta,
  });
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
  // Cap each tick so a sudden 100MB log dump doesn't blow memory. The rest
  // gets picked up on the next tick.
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
    // Find the last `\n` within what we read. The cursor advances only that
    // far: anything past it is a partial line we leave for the next tick.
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

function loadOrInitCursor(db: DB, filePath: string): CursorRow {
  const existing = db
    .select()
    .from(chatIngestCursor)
    .where(eq(chatIngestCursor.id, CURSOR_ID))
    .get();
  if (existing) return existing;
  const now = new Date();
  const seeded: CursorRow = {
    id: CURSOR_ID,
    filePath,
    inode: null,
    byteOffset: 0,
    updatedAt: now,
  };
  db.insert(chatIngestCursor).values(seeded).run();
  return seeded;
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

// Test helper: inspect the persisted cursor.
export function readCursorForTests(db: DB): CursorRow | undefined {
  return db
    .select()
    .from(chatIngestCursor)
    .where(eq(chatIngestCursor.id, CURSOR_ID))
    .get();
}

// Test helper: count chat rows.
export function countChatRowsForTests(db: DB): number {
  return db.select().from(chatMessages).all().length;
}

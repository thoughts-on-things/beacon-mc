// Chat persistence + read service. Lives in shared so both `admin-rpc`
// (write side: log ingest + RCON bridge) and `web` (read side + composer)
// can call the same code path against the same SQLite file. Keeping the
// redaction policy here means a player viewer can never see deleted text
// no matter which entrypoint reads.

import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  chatMessages,
  user,
  userProfile,
  type ChatSource,
  type Role,
  type Status,
} from "./db/index.js";
import * as schema from "./db/index.js";
import { CHAT_BODY_MAX } from "./chat.js";
import type {
  ChatAuthorLink,
  ChatCursor,
  ChatMessage,
  ChatPage,
} from "./chat.js";

export type ChatDb = BetterSQLite3Database<typeof schema>;

const ALLOWED_CONTROL = new Set(["\n", "\t"]);

export class ChatValidationError extends Error {
  constructor(
    message: string,
    readonly code: "EMPTY" | "TOO_LONG" | "INVALID_SOURCE",
  ) {
    super(message);
  }
}

// We don't HTML-escape: React escapes at render. We normalize the text so
// storage and rendering can't be confused by trailing whitespace, invisible
// control codes, mixed Unicode forms, or oversize payloads. We reject rather
// than silently truncate so callers learn about bad input.
export function sanitizeChatBody(raw: string): string {
  const normalized = raw.normalize("NFC");
  let stripped = "";
  for (const ch of normalized) {
    const code = ch.codePointAt(0)!;
    const isControl = code < 0x20 || code === 0x7f;
    if (isControl && !ALLOWED_CONTROL.has(ch)) continue;
    stripped += ch;
  }
  const trimmed = stripped.trim();
  if (trimmed.length === 0) {
    throw new ChatValidationError("body cannot be empty", "EMPTY");
  }
  if (trimmed.length > CHAT_BODY_MAX) {
    throw new ChatValidationError(
      `body exceeds ${CHAT_BODY_MAX} characters`,
      "TOO_LONG",
    );
  }
  return trimmed;
}

export type InsertChatArgs = {
  source: ChatSource;
  body: string;
  authorDisplayName: string;
  authorUserId?: string | null;
  authorMcUsername?: string | null;
  meta?: unknown;
  now?: Date;
};

export type InsertedChatMessage = {
  id: string;
  createdAt: string;
};

export function insertChatMessage(
  db: ChatDb,
  args: InsertChatArgs,
): InsertedChatMessage {
  const body = sanitizeChatBody(args.body);
  const id = randomUUID();
  const createdAt = args.now ?? new Date();
  db.insert(chatMessages)
    .values({
      id,
      createdAt,
      source: args.source,
      body,
      authorDisplayName: args.authorDisplayName,
      authorUserId: args.authorUserId ?? null,
      authorMcUsername: args.authorMcUsername ?? null,
      metaJson: args.meta === undefined ? null : JSON.stringify(args.meta),
    })
    .run();
  return { id, createdAt: createdAt.toISOString() };
}

export type UpdateMetaArgs = {
  messageId: string;
  // Pass `null` to clear meta. Anything else is JSON-stringified verbatim.
  meta: unknown;
};

// Silently no-ops on soft-deleted messages: the audit log is the source of
// truth, so tombstones stay frozen.
export function updateChatMessageMeta(
  db: ChatDb,
  args: UpdateMetaArgs,
): { updated: boolean } {
  const result = db
    .update(chatMessages)
    .set({
      metaJson: args.meta === null ? null : JSON.stringify(args.meta),
    })
    .where(
      and(eq(chatMessages.id, args.messageId), sql`${chatMessages.deletedAt} is null`),
    )
    .run();
  return { updated: result.changes > 0 };
}

export type SoftDeleteArgs = {
  messageId: string;
  byUserId: string;
  now?: Date;
};

export function softDeleteChatMessage(
  db: ChatDb,
  args: SoftDeleteArgs,
): { deleted: boolean } {
  const result = db
    .update(chatMessages)
    .set({
      deletedAt: args.now ?? new Date(),
      deletedByUserId: args.byUserId,
    })
    .where(
      and(eq(chatMessages.id, args.messageId), sql`${chatMessages.deletedAt} is null`),
    )
    .run();
  return { deleted: result.changes > 0 };
}

export type ListChatOptions = {
  // The caller authorises the requester; this service consults the role
  // only to decide whether deleted bodies are visible.
  viewerRole: Role;
  limit?: number;
  before?: ChatCursor | null;
  // When set, returns only messages strictly newer than the cursor (used by
  // the live poller to fetch deltas without re-rendering the whole page).
  after?: ChatCursor | null;
  sources?: readonly ChatSource[];
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function listChatMessages(db: ChatDb, opts: ListChatOptions): ChatPage {
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const conditions = [] as ReturnType<typeof eq>[];
  if (opts.sources && opts.sources.length > 0) {
    conditions.push(inArray(chatMessages.source, opts.sources as ChatSource[]));
  }
  if (opts.before) {
    const cursorTs = new Date(opts.before.createdAt);
    // Strict keyset: rows older than the cursor, breaking ties by id so
    // duplicate timestamps don't surface a row twice.
    conditions.push(
      or(
        lt(chatMessages.createdAt, cursorTs),
        and(eq(chatMessages.createdAt, cursorTs), lt(chatMessages.id, opts.before.id)),
      )!,
    );
  }
  if (opts.after) {
    const cursorTs = new Date(opts.after.createdAt);
    conditions.push(
      or(
        gt(chatMessages.createdAt, cursorTs),
        and(
          eq(chatMessages.createdAt, cursorTs),
          gt(chatMessages.id, opts.after.id),
        ),
      )!,
    );
  }

  const rows = db
    .select()
    .from(chatMessages)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
    .limit(limit + 1)
    .all();

  const slice = rows.slice(0, limit);
  const nextCursor: ChatCursor | null =
    rows.length > limit && slice.length > 0
      ? {
          createdAt: slice[slice.length - 1]!.createdAt.toISOString(),
          id: slice[slice.length - 1]!.id,
        }
      : null;

  const linksByUserId = resolveAuthorLinks(
    db,
    slice.map((r) => r.authorUserId).filter((v): v is string => Boolean(v)),
  );

  return {
    messages: slice.map((row) => toChatMessage(row, opts.viewerRole, linksByUserId)),
    nextCursor,
  };
}

function toChatMessage(
  row: typeof chatMessages.$inferSelect,
  viewerRole: Role,
  linksByUserId: Map<string, ChatAuthorLink>,
): ChatMessage {
  const deleted = row.deletedAt !== null;
  const showOriginal = !deleted || viewerRole === "admin";
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    source: row.source,
    body: showOriginal ? row.body : null,
    deleted,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    authorDisplayName: row.authorDisplayName,
    authorUserId: row.authorUserId,
    authorMcUsername: row.authorMcUsername,
    authorLink: row.authorUserId
      ? linksByUserId.get(row.authorUserId) ?? null
      : null,
    meta: row.metaJson ? safeJsonParse(row.metaJson) : null,
  };
}

function resolveAuthorLinks(
  db: ChatDb,
  userIds: string[],
): Map<string, ChatAuthorLink> {
  const result = new Map<string, ChatAuthorLink>();
  if (userIds.length === 0) return result;
  const rows = db
    .select({
      userId: user.id,
      role: userProfile.role,
      status: userProfile.status,
    })
    .from(userProfile)
    .innerJoin(user, eq(user.id, userProfile.userId))
    .where(inArray(user.id, userIds))
    .all();
  for (const row of rows) {
    result.set(row.userId, {
      userId: row.userId,
      role: row.role as Role,
      status: row.status as Status,
    });
  }
  return result;
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

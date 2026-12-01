// Activity-event persistence + read service. Shared so both `admin-rpc`
// (write side: log piggyback + advancement file scanner) and `web` (read
// side: profile pages, summaries) can call the same code path against the
// same SQLite file.
//
// Author identity is resolved at READ time: we snapshot `mcUsername` at
// write time so renames don't rewrite history, but we join to
// `user_profile.mcUsername` on every list query so a player who claims
// their MC username *after* an event is recorded still gets credit
// without a backfill job.

import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  activityEvents,
  user,
  userProfile,
  type ActivityKind,
  type Role,
  type Status,
} from "./db/index.js";
import * as schema from "./db/index.js";

export type ActivityDb = BetterSQLite3Database<typeof schema>;

export type ActivityActorLink = {
  userId: string;
  role: Role;
  status: Status;
};

export type ActivityPosition = {
  world?: string | null;
  x: number;
  y: number;
  z: number;
};

export type ActivityEvent = {
  id: string;
  ts: string;
  kind: ActivityKind;
  mcUsername: string | null;
  mcUuid: string | null;
  position: ActivityPosition | null;
  payload: unknown;
  // Resolved at read time. `null` when no approved user has claimed this
  // MC username (covers anonymous joins, legacy data, foreign-server bots).
  actorLink: ActivityActorLink | null;
};

export type ActivityCursor = {
  ts: string;
  id: string;
};

export type ActivityPage = {
  events: ActivityEvent[];
  nextCursor: ActivityCursor | null;
};

// Recipe-book unlocks (`*:recipes/*`) fire constantly in Minecraft — crafting
// or picking up almost anything silently completes one — and vanilla itself
// hides them from the advancements screen. They aren't achievements, so we drop
// them from every player-facing feed, recap, and leaderboard at READ time.
// Ingestion still records them (no backfill, fully reversible): remove the
// `excludeRecipes` flags / `notRecipeAdvancement()` predicate and they return.
export function isRecipeAdvancementKey(key: string | null | undefined): boolean {
  return typeof key === "string" && key.includes(":recipes/");
}

export function isRecipeAdvancementEvent(event: {
  kind: ActivityKind;
  payload: unknown;
}): boolean {
  if (event.kind !== "advancement") return false;
  const key = (event.payload as { key?: unknown } | null | undefined)?.key;
  return isRecipeAdvancementKey(typeof key === "string" ? key : null);
}

// Drizzle predicate that excludes recipe-unlock advancements from a query over
// `activity_events`. Non-advancement rows always pass; only advancement rows
// whose `payload.key` looks like `<namespace>:recipes/...` are dropped.
export function notRecipeAdvancement(): SQL {
  // COALESCE so an advancement with a null/missing payload key is treated as a
  // normal advancement (passes), not silently dropped by SQL NULL semantics —
  // only keys that actually contain `:recipes/` are excluded.
  return sql`NOT (${activityEvents.kind} = 'advancement' AND COALESCE(json_extract(${activityEvents.payloadJson}, '$.key'), '') LIKE '%:recipes/%')`;
}

export type InsertActivityArgs = {
  kind: ActivityKind;
  ts: Date;
  // Stable per-source key. Format `<source>:<stable>`, e.g.
  // `log:<inode>:<byteOffset>` or `adv:<uuid>:<advancement-key>`.
  dedupeKey: string;
  mcUsername?: string | null;
  mcUuid?: string | null;
  position?: ActivityPosition | null;
  payload?: unknown;
};

export type InsertActivityResult = {
  // `false` when the dedupe key already existed: caller can treat as a
  // safe no-op. Lets backfill report `inserted / skipped` totals.
  inserted: boolean;
  id: string;
};

// Hot-path insert. Uses INSERT OR IGNORE on the dedupe-key unique index so
// re-scans of the same source produce zero new rows.
export function insertActivityEvent(
  db: ActivityDb,
  args: InsertActivityArgs,
): InsertActivityResult {
  const id = randomUUID();
  const lower = args.mcUsername ? args.mcUsername.toLowerCase() : null;
  const result = db
    .insert(activityEvents)
    .values({
      id,
      ts: args.ts,
      kind: args.kind,
      mcUsername: args.mcUsername ?? null,
      mcUsernameLower: lower,
      mcUuid: args.mcUuid ?? null,
      world: args.position?.world ?? null,
      posX: args.position?.x ?? null,
      posY: args.position?.y ?? null,
      posZ: args.position?.z ?? null,
      payloadJson:
        args.payload === undefined ? null : JSON.stringify(args.payload),
      dedupeKey: args.dedupeKey,
    })
    .onConflictDoNothing({ target: activityEvents.dedupeKey })
    .run();
  return { inserted: result.changes > 0, id };
}

export type ListActivityOptions = {
  limit?: number;
  before?: ActivityCursor | null;
  kinds?: readonly ActivityKind[];
  mcUsernameLower?: string | null;
  /** Drop recipe-unlock advancements (see `notRecipeAdvancement`). Player-facing
   * readers pass `true`; the admin activity log leaves it off to stay literal. */
  excludeRecipes?: boolean;
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function listActivityEvents(
  db: ActivityDb,
  opts: ListActivityOptions = {},
): ActivityPage {
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const conditions: SQL[] = [];
  if (opts.kinds && opts.kinds.length > 0) {
    conditions.push(inArray(activityEvents.kind, opts.kinds as ActivityKind[]));
  }
  if (opts.mcUsernameLower) {
    conditions.push(eq(activityEvents.mcUsernameLower, opts.mcUsernameLower));
  }
  // Cursor-safe: filtering in SQL (not post-fetch) keeps `limit + 1`
  // look-ahead pagination correct so "load older" never returns short pages.
  if (opts.excludeRecipes) {
    conditions.push(notRecipeAdvancement());
  }
  if (opts.before) {
    const cursorTs = new Date(opts.before.ts);
    // Strict keyset, ties broken by id so duplicate timestamps don't surface
    // a row twice or skip one.
    conditions.push(
      or(
        lt(activityEvents.ts, cursorTs),
        and(eq(activityEvents.ts, cursorTs), lt(activityEvents.id, opts.before.id)),
      )!,
    );
  }

  const rows = db
    .select()
    .from(activityEvents)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(activityEvents.ts), desc(activityEvents.id))
    .limit(limit + 1)
    .all();

  const slice = rows.slice(0, limit);
  const linkByUsername = resolveActorLinks(
    db,
    slice
      .map((r) => r.mcUsernameLower)
      .filter((v): v is string => Boolean(v)),
  );

  const nextCursor: ActivityCursor | null =
    rows.length > limit && slice.length > 0
      ? {
          ts: slice[slice.length - 1]!.ts.toISOString(),
          id: slice[slice.length - 1]!.id,
        }
      : null;

  return {
    events: slice.map((row) => toActivityEvent(row, linkByUsername)),
    nextCursor,
  };
}

function toActivityEvent(
  row: typeof activityEvents.$inferSelect,
  linkByUsername: Map<string, ActivityActorLink>,
): ActivityEvent {
  const position: ActivityPosition | null =
    row.posX !== null && row.posY !== null && row.posZ !== null
      ? { world: row.world, x: row.posX, y: row.posY, z: row.posZ }
      : null;
  return {
    id: row.id,
    ts: row.ts.toISOString(),
    kind: row.kind,
    mcUsername: row.mcUsername,
    mcUuid: row.mcUuid,
    position,
    payload: row.payloadJson ? safeJsonParse(row.payloadJson) : null,
    actorLink: row.mcUsernameLower
      ? linkByUsername.get(row.mcUsernameLower) ?? null
      : null,
  };
}

function resolveActorLinks(
  db: ActivityDb,
  mcUsernamesLower: string[],
): Map<string, ActivityActorLink> {
  const result = new Map<string, ActivityActorLink>();
  if (mcUsernamesLower.length === 0) return result;
  // `userProfile.mcUsername` stores the as-typed name (case preserved for
  // display). We lowercase in JS to keep the SQL portable across drizzle
  // dialects: small player counts make this trivial. Only approved users
  // get a link; pending/revoked profiles exist in the DB but shouldn't be
  // surfaced as the named actor on a public feed.
  const rows = db
    .select({
      mcUsername: userProfile.mcUsername,
      userId: user.id,
      role: userProfile.role,
      status: userProfile.status,
    })
    .from(userProfile)
    .innerJoin(user, eq(user.id, userProfile.userId))
    .where(
      and(
        isNotNull(userProfile.mcUsername),
        eq(userProfile.status, "approved"),
      ),
    )
    .all();
  const targets = new Set(mcUsernamesLower);
  for (const row of rows) {
    if (!row.mcUsername) continue;
    const lower = row.mcUsername.toLowerCase();
    if (!targets.has(lower)) continue;
    result.set(lower, {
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

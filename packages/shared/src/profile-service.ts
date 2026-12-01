// Player-profile read service. Backs `/players/[username]` and combines
// five sources for a single MC username:
//
//   - `mc_player_presence` for first-seen / last-seen / online / uuid
//   - `user_profile` + `user` for the optional linked app account
//   - `activity_events` aggregate counts (advancements, deaths, joins)
//   - `activity_events` first page for the recent-activity feed
//   - `mc_player_stats` lifetime totals (playtime, kills, distance, …)
//
// Activity-event counts and `mc_player_stats` totals answer different
// questions and are kept distinct: the recent-activity counts measure
// what the log parser has *observed* (recent fidelity, resets if logs
// rotate), while `mc_player_stats` mirrors Minecraft's own lifetime
// counters from the stats JSON (`world/stats` on 1.21-era worlds,
// `world/players/stats` on 26.1+) for leaderboards. The profile surfaces
// both: recent counts in the stat strip, lifetime totals in the
// "Totals to date" card.

import { and, count, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  activityEvents,
  mcPlayerPresence,
  mcPlayerStats,
  user,
  userProfile,
  type McSyncStatus,
  type Role,
  type Status,
} from "./db/index.js";
import * as schema from "./db/index.js";
import {
  listActivityEvents,
  notRecipeAdvancement,
  type ActivityPage,
} from "./activity-service.js";

export type ProfileDb = BetterSQLite3Database<typeof schema>;

export type ProfilePresence = {
  mcUsername: string;
  mcUuid: string | null;
  online: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type ProfileLinkedUser = {
  userId: string;
  role: Role;
  status: Status;
  mcSyncStatus: McSyncStatus;
  joinedAt: string;
};

export type ProfileCounts = {
  advancements: number;
  deaths: number;
  joins: number;
};

// Lifetime totals from `mc_player_stats`: Minecraft's own counters,
// ingested from `world/stats/<uuid>.json`. `null` when the player has
// no stats row yet (never observed by the stats ingester).
export type ProfileStats = {
  playTimeTicks: number;
  deaths: number;
  mobKills: number;
  distanceCm: number;
  blocksMined: number;
  updatedAt: string;
};

export type PlayerProfile = {
  // Preferred display form, case preserved. Sourced from presence first,
  // then the linked user_profile claim, then the URL fallback (callers
  // pass the lowercased lookup; we surface the best-known cased name).
  mcUsername: string;
  mcUsernameLower: string;
  mcUuid: string | null;
  presence: ProfilePresence | null;
  linkedUser: ProfileLinkedUser | null;
  counts: ProfileCounts;
  stats: ProfileStats | null;
  recentActivity: ActivityPage;
};

export type GetPlayerProfileArgs = {
  mcUsernameLower: string;
  activityLimit?: number;
};

const DEFAULT_ACTIVITY_LIMIT = 30;
const MAX_ACTIVITY_LIMIT = 100;

// Returns `null` when the username has no presence row, no linked user
// claim, and no recorded activity. Callers should surface a 404 in that
// case: anything else means we have at least one signal worth showing.
export function getPlayerProfile(
  db: ProfileDb,
  args: GetPlayerProfileArgs,
): PlayerProfile | null {
  const lower = args.mcUsernameLower.trim().toLowerCase();
  if (!lower) return null;

  const presenceRow = db
    .select()
    .from(mcPlayerPresence)
    .where(eq(mcPlayerPresence.mcUsernameLower, lower))
    .get();

  // Beacon stores the Minecraft Services name with its original casing,
  // while the canonical lookup is lowercased. SQLite has no portable
  // `LOWER(col) = ?` index without a generated column, but at
  // friends-and-family scale a JS-side scan over `userProfile` is cheap
  // and avoids carrying a precomputed `mcUsernameLower` column.
  const linkedRow = findLinkedByLowercase(db, lower);

  const limit = clampLimit(args.activityLimit);
  const recentActivity = listActivityEvents(db, {
    mcUsernameLower: lower,
    limit,
    excludeRecipes: true,
  });

  const hasAnySignal =
    Boolean(presenceRow) ||
    Boolean(linkedRow) ||
    recentActivity.events.length > 0;
  if (!hasAnySignal) return null;

  const counts = countActivityByKind(db, lower);
  const stats = loadPlayerStats(db, {
    mcUuid: presenceRow?.mcUuid ?? null,
    mcUsernameLower: lower,
  });

  const displayName =
    presenceRow?.mcUsername ??
    linkedRow?.mcUsername ??
    recentActivity.events[0]?.mcUsername ??
    lower;

  return {
    mcUsername: displayName,
    mcUsernameLower: lower,
    mcUuid: presenceRow?.mcUuid ?? null,
    presence: presenceRow
      ? {
          mcUsername: presenceRow.mcUsername,
          mcUuid: presenceRow.mcUuid,
          online: presenceRow.online,
          firstSeenAt: presenceRow.firstSeenAt.toISOString(),
          lastSeenAt: presenceRow.lastSeenAt.toISOString(),
        }
      : null,
    linkedUser: linkedRow
      ? {
          userId: linkedRow.userId,
          role: linkedRow.role as Role,
          status: linkedRow.status as Status,
          mcSyncStatus: linkedRow.mcSyncStatus as McSyncStatus,
          joinedAt: linkedRow.joinedAt.toISOString(),
        }
      : null,
    counts,
    stats,
    recentActivity,
  };
}

// Loads the lifetime-stats row for a player. `mc_player_stats` is keyed
// by UUID (the stats file name), and presence is the only place we learn
// a player's UUID: so prefer the UUID lookup, then fall back to the
// lowercase-username index for rows ingested before presence recorded
// the UUID. Returns `null` when no stats row exists yet.
function loadPlayerStats(
  db: ProfileDb,
  args: { mcUuid: string | null; mcUsernameLower: string },
): ProfileStats | null {
  const row =
    (args.mcUuid
      ? db
          .select()
          .from(mcPlayerStats)
          .where(eq(mcPlayerStats.mcUuid, args.mcUuid))
          .get()
      : undefined) ??
    db
      .select()
      .from(mcPlayerStats)
      .where(eq(mcPlayerStats.mcUsernameLower, args.mcUsernameLower))
      .get();
  if (!row) return null;
  return {
    playTimeTicks: row.playTimeTicks,
    deaths: row.deaths,
    mobKills: row.mobKills,
    distanceCm: row.distanceCm,
    blocksMined: row.blocksMined,
    updatedAt: row.updatedAt.toISOString(),
  };
}

type LinkedRow = {
  userId: string;
  mcUsername: string | null;
  mcSyncStatus: string;
  role: string;
  status: string;
  joinedAt: Date;
};

function findLinkedByLowercase(
  db: ProfileDb,
  mcUsernameLower: string,
): LinkedRow | null {
  // Drizzle/SQLite has no portable `LOWER(col) = ?` index here without a
  // generated column. The user count is small (friends-and-family); a
  // full scan on `userProfile` filtered to `mcUsername IS NOT NULL` is
  // fine. Same shape as `activity-service.resolveActorLinks`.
  const rows = db
    .select({
      userId: user.id,
      mcUsername: userProfile.mcUsername,
      mcSyncStatus: userProfile.mcSyncStatus,
      role: userProfile.role,
      status: userProfile.status,
      joinedAt: user.createdAt,
    })
    .from(userProfile)
    .innerJoin(user, eq(user.id, userProfile.userId))
    .all();
  for (const row of rows) {
    if (row.mcUsername && row.mcUsername.toLowerCase() === mcUsernameLower) {
      return row;
    }
  }
  return null;
}

function countActivityByKind(
  db: ProfileDb,
  mcUsernameLower: string,
): ProfileCounts {
  const rows = db
    .select({
      kind: activityEvents.kind,
      n: count(activityEvents.id),
    })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.mcUsernameLower, mcUsernameLower),
        notRecipeAdvancement(),
      ),
    )
    .groupBy(activityEvents.kind)
    .all();
  const counts: ProfileCounts = { advancements: 0, deaths: 0, joins: 0 };
  for (const row of rows) {
    if (row.kind === "advancement") counts.advancements = Number(row.n);
    else if (row.kind === "death") counts.deaths = Number(row.n);
    else if (row.kind === "join") counts.joins = Number(row.n);
  }
  return counts;
}

function clampLimit(limit: number | undefined): number {
  if (!limit) return DEFAULT_ACTIVITY_LIMIT;
  return Math.min(Math.max(limit, 1), MAX_ACTIVITY_LIMIT);
}

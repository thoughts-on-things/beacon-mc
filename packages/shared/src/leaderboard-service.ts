// Read service for leaderboards. Combines `mc_player_stats` (ingested from
// Minecraft stats JSON: `<world>/stats` on 1.21-era worlds,
// `<world>/players/stats` on 26.1+) with the existing activity-event count
// for advancements, joins to `user_profile` for
// linked-account chips, and ranks each board with **dense ties**:
//
//   value 100 → rank 1
//   value 100 → rank 1   ← tie
//   value  90 → rank 2   ← rank does NOT skip past the tie
//
// Why dense rank: leaderboards on a friends-and-family server look
// silly with skipped numbers (1, 2, 2, 4 reads as "the tied players
// pushed the next one out of #3"). Dense rank keeps the visual short
// and the ordering intuitive. Captions on the cards say "ties share
// a rank" so readers know.

import { asc, count, desc, eq, isNotNull, sql } from "drizzle-orm";
import { notRecipeAdvancement } from "./activity-service.js";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  activityEvents,
  mcPlayerPresence,
  mcPlayerStats,
  user,
  userProfile,
  type Role,
  type Status,
} from "./db/index.js";
import * as schema from "./db/index.js";

export type LeaderboardDb = BetterSQLite3Database<typeof schema>;

export type LeaderboardLinkedUser = {
  userId: string;
  role: Role;
  status: Status;
};

export type LeaderboardEntry = {
  rank: number;
  mcUsername: string;
  mcUsernameLower: string;
  mcUuid: string | null;
  value: number;
  // Pre-formatted human label (e.g. "12h 4m" for playtime, "1.4 km"
  // for distance). Services format here so the UI doesn't have to
  // know the metric semantics.
  display: string;
  linked: LeaderboardLinkedUser | null;
};

export type LeaderboardBoard = {
  metric: LeaderboardMetric;
  title: string;
  caption: string;
  entries: LeaderboardEntry[];
};

export const LEADERBOARD_METRICS = [
  "playtime",
  "advancements",
  "mob_kills",
  "deaths",
  "distance",
  "blocks_mined",
] as const;
export type LeaderboardMetric = (typeof LEADERBOARD_METRICS)[number];

export type Leaderboards = Record<LeaderboardMetric, LeaderboardBoard>;

export type GetLeaderboardsOptions = {
  // Cap per-board to keep the page render bounded; the top N are what
  // people care about anyway. 25 = comfortably more than a typical
  // friends-and-family roster, room for ties.
  limit?: number;
};

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

const BOARD_META: Record<
  LeaderboardMetric,
  { title: string; caption: string }
> = {
  playtime: {
    title: "Playtime",
    caption: "From Minecraft stats files. Ties share a rank.",
  },
  advancements: {
    title: "Advancements",
    caption: "Counted from the activity feed. Ties share a rank.",
  },
  mob_kills: {
    title: "Mob kills",
    caption: "From Minecraft stats files. Ties share a rank.",
  },
  deaths: {
    title: "Deaths",
    caption: "From Minecraft stats files. Ties share a rank.",
  },
  distance: {
    title: "Distance traveled",
    caption:
      "Sum of on-foot movement (walk, sprint, swim, climb, fly). Boats and mounts are excluded.",
  },
  blocks_mined: {
    title: "Blocks mined",
    caption: "Sum of all block-mining counters from Minecraft stats.",
  },
};

export function getLeaderboards(
  db: LeaderboardDb,
  opts: GetLeaderboardsOptions = {},
): Leaderboards {
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const links = loadActorLinks(db);

  return {
    playtime: buildStatBoard(db, "playtime", limit, links, (row) => ({
      value: row.playTimeTicks,
      display: formatPlaytime(row.playTimeTicks),
    })),
    deaths: buildStatBoard(db, "deaths", limit, links, (row) => ({
      value: row.deaths,
      display: row.deaths.toString(),
    })),
    mob_kills: buildStatBoard(db, "mob_kills", limit, links, (row) => ({
      value: row.mobKills,
      display: row.mobKills.toString(),
    })),
    distance: buildStatBoard(db, "distance", limit, links, (row) => ({
      value: row.distanceCm,
      display: formatDistance(row.distanceCm),
    })),
    blocks_mined: buildStatBoard(db, "blocks_mined", limit, links, (row) => ({
      value: row.blocksMined,
      display: row.blocksMined.toString(),
    })),
    advancements: buildAdvancementBoard(db, limit, links),
  };
}

type StatRow = {
  mcUuid: string;
  mcUsernameLower: string | null;
  playTimeTicks: number;
  deaths: number;
  mobKills: number;
  distanceCm: number;
  blocksMined: number;
};

function buildStatBoard(
  db: LeaderboardDb,
  metric: LeaderboardMetric,
  limit: number,
  links: Map<string, LeaderboardLinkedUser>,
  pick: (row: StatRow) => { value: number; display: string },
): LeaderboardBoard {
  const orderColumn = statOrderColumn(metric);
  const rows = db
    .select({
      mcUuid: mcPlayerStats.mcUuid,
      mcUsernameLower: mcPlayerStats.mcUsernameLower,
      playTimeTicks: mcPlayerStats.playTimeTicks,
      deaths: mcPlayerStats.deaths,
      mobKills: mcPlayerStats.mobKills,
      distanceCm: mcPlayerStats.distanceCm,
      blocksMined: mcPlayerStats.blocksMined,
      presenceUsername: mcPlayerPresence.mcUsername,
    })
    .from(mcPlayerStats)
    .leftJoin(
      mcPlayerPresence,
      eq(mcPlayerPresence.mcUsernameLower, mcPlayerStats.mcUsernameLower),
    )
    // Username-lower as the deterministic tie-breaker. SQL doesn't
    // guarantee stable ordering when the primary key ties, so spell
    // it out: otherwise tests and renders flap between runs.
    .orderBy(desc(orderColumn), asc(mcPlayerStats.mcUsernameLower))
    .limit(limit + 1) // overshoot so a tie at the boundary stays visible
    .all();

  const entries: LeaderboardEntry[] = [];
  let lastValue: number | null = null;
  let denseRank = 0;
  for (const row of rows) {
    const { value, display } = pick(row);
    // Skip players who never accumulated this stat: a board of zeros
    // is noise. Any non-zero player is fair game.
    if (value <= 0) continue;
    if (value !== lastValue) {
      denseRank += 1;
      lastValue = value;
    }
    if (entries.length >= limit && denseRank > entries[entries.length - 1]!.rank) {
      // Past the limit AND past the last tie: stop. Ties at the
      // boundary stay together.
      break;
    }
    entries.push({
      rank: denseRank,
      mcUsername:
        row.presenceUsername ?? row.mcUsernameLower ?? row.mcUuid.slice(0, 8),
      mcUsernameLower: row.mcUsernameLower ?? row.mcUuid.toLowerCase(),
      mcUuid: row.mcUuid,
      value,
      display,
      linked: lookupLink(links, row.mcUsernameLower),
    });
  }

  return {
    metric,
    title: BOARD_META[metric].title,
    caption: BOARD_META[metric].caption,
    entries,
  };
}

function statOrderColumn(metric: LeaderboardMetric) {
  switch (metric) {
    case "playtime":
      return mcPlayerStats.playTimeTicks;
    case "deaths":
      return mcPlayerStats.deaths;
    case "mob_kills":
      return mcPlayerStats.mobKills;
    case "distance":
      return mcPlayerStats.distanceCm;
    case "blocks_mined":
      return mcPlayerStats.blocksMined;
    case "advancements":
      // Unreachable: advancements has its own builder, but the type
      // narrowing forces a return. Pick something stable so a future
      // refactor doesn't silently order by a random column.
      return mcPlayerStats.playTimeTicks;
  }
}

function buildAdvancementBoard(
  db: LeaderboardDb,
  limit: number,
  links: Map<string, LeaderboardLinkedUser>,
): LeaderboardBoard {
  const rows = db
    .select({
      mcUsernameLower: activityEvents.mcUsernameLower,
      mcUsername: sql<string | null>`MAX(${activityEvents.mcUsername})`,
      mcUuid: sql<string | null>`MAX(${activityEvents.mcUuid})`,
      value: count(activityEvents.id),
    })
    .from(activityEvents)
    .where(
      sql`${activityEvents.kind} = 'advancement' AND ${activityEvents.mcUsernameLower} IS NOT NULL AND ${notRecipeAdvancement()}`,
    )
    .groupBy(activityEvents.mcUsernameLower)
    .orderBy(desc(count(activityEvents.id)), asc(activityEvents.mcUsernameLower))
    .limit(limit + 1)
    .all();

  const entries: LeaderboardEntry[] = [];
  let lastValue: number | null = null;
  let denseRank = 0;
  for (const row of rows) {
    const value = Number(row.value);
    if (!row.mcUsernameLower || value <= 0) continue;
    if (value !== lastValue) {
      denseRank += 1;
      lastValue = value;
    }
    if (entries.length >= limit && denseRank > entries[entries.length - 1]!.rank) {
      break;
    }
    entries.push({
      rank: denseRank,
      mcUsername: row.mcUsername ?? row.mcUsernameLower,
      mcUsernameLower: row.mcUsernameLower,
      mcUuid: row.mcUuid,
      value,
      display: value.toString(),
      linked: lookupLink(links, row.mcUsernameLower),
    });
  }

  return {
    metric: "advancements",
    title: BOARD_META.advancements.title,
    caption: BOARD_META.advancements.caption,
    entries,
  };
}

function lookupLink(
  links: Map<string, LeaderboardLinkedUser>,
  mcUsernameLower: string | null,
): LeaderboardLinkedUser | null {
  if (!mcUsernameLower) return null;
  return links.get(mcUsernameLower) ?? null;
}

function loadActorLinks(
  db: LeaderboardDb,
): Map<string, LeaderboardLinkedUser> {
  const result = new Map<string, LeaderboardLinkedUser>();
  const rows = db
    .select({
      userId: user.id,
      mcUsername: userProfile.mcUsername,
      role: userProfile.role,
      status: userProfile.status,
    })
    .from(userProfile)
    .innerJoin(user, eq(user.id, userProfile.userId))
    .where(isNotNull(userProfile.mcUsername))
    .all();
  for (const row of rows) {
    if (!row.mcUsername) continue;
    result.set(row.mcUsername.toLowerCase(), {
      userId: row.userId,
      role: row.role as Role,
      status: row.status as Status,
    });
  }
  return result;
}

const TICKS_PER_SECOND = 20;

export function formatPlaytime(ticks: number): string {
  if (ticks <= 0) return "0m";
  const totalSeconds = Math.floor(ticks / TICKS_PER_SECOND);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function formatDistance(cm: number): string {
  if (cm <= 0) return "0 m";
  if (cm < 1_000) return `${cm} cm`;
  if (cm < 100_000) return `${(cm / 100).toFixed(0)} m`;
  return `${(cm / 100_000).toFixed(1)} km`;
}

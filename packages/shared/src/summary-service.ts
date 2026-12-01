// Daily-summary generator + reader. Backs `/today`, `/today/[date]`,
// and per-player profile sections.
//
// Storage shape: `daily_summaries(date, scope, payload_json)` with
// composite PK `(date, scope)`. `scope` is `world` or
// `player:<mc_username_lower>`. Each row's payload is a self-contained
// JSON snapshot: totals, deltas, events for that day.
//
// Idempotency contract: `generateDailySummariesForDate` first
// `DELETE`s every row for the date, then inserts the new ones in the
// same transaction. This means re-running over a day where players
// since left the activity feed (or were manually deleted) doesn't
// leave stale rows behind. "Regenerate replaces the whole date": no
// row-by-row reconciliation.
//
// Stats deltas: `totals` are a snapshot of `mc_player_stats` at
// generation time (NOT exactly midnight UTC, since stats files don't
// expose end-of-day values). The scheduler runs a few minutes after
// midnight UTC, so the snapshot is "close to end of day". `deltas` =
// today_totals − yesterday_summary_totals, or `null` when no prior
// summary exists. The first day a player appears, deltas are absent;
// from day two on, they're well-defined.

import { and, eq, gte, lt } from "drizzle-orm";
import { isRecipeAdvancementKey } from "./activity-service.js";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import {
  activityEvents,
  dailySummaries,
  mcPlayerStats,
} from "./db/index.js";
import * as schema from "./db/index.js";
import type { ActivityKind } from "./db/app-schema.js";

export type SummaryDb = BetterSQLite3Database<typeof schema>;

export type DailyTotals = {
  playTimeTicks: number;
  deaths: number;
  mobKills: number;
  distanceCm: number;
  blocksMined: number;
};

export type DailyAdvancement = { key: string; ts: string };
export type DailyNotableEvent = {
  kind: ActivityKind;
  ts: string;
  payload: unknown;
};

// Per-player recap.
//
// `totals` is a snapshot of `mc_player_stats` at generation time.
// `deltas` is `totals - yesterday_summary.totals` (null when no
// prior summary). The fields are listed separately so consumers can
// render either ("X has played 12h total / +30m today").
export type PlayerSummary = {
  date: string;
  scope: `player:${string}`;
  mcUsername: string;
  mcUsernameLower: string;
  mcUuid: string | null;
  totals: DailyTotals;
  deltas: DailyTotals | null;
  events: {
    sessionsCount: number;
    deathsCount: number;
    advancementsEarned: DailyAdvancement[];
    notableEvents: DailyNotableEvent[];
  };
};

export type WorldSummary = {
  date: string;
  scope: "world";
  activePlayerCount: number;
  totalSessions: number;
  totalDeaths: number;
  totalAdvancements: number;
  totalBroadcasts: number;
  topPlaytime: Array<{
    mcUsername: string;
    mcUsernameLower: string;
    deltaTicks: number;
  }>;
  topAdvancements: Array<{
    mcUsername: string;
    mcUsernameLower: string;
    count: number;
  }>;
  // World-level notable events for the recap feed: broadcasts plus any
  // attributed death rows. Cap is high enough to render a day cleanly
  // but low enough that payload size stays bounded.
  notableEvents: DailyNotableEvent[];
};

export type DailySummary = PlayerSummary | WorldSummary;

export type GenerateResult = {
  date: string;
  playerSummariesWritten: number;
  worldSummaryWritten: boolean;
  // Active player count for the date (anyone with at least one
  // activity event). World row is always written even when zero.
  activePlayerCount: number;
};

export type GenerateOptions = {
  // Override the "now" used for snapshot totals. Tests set this so
  // they can compare predictable values; production passes nothing
  // and we use `new Date()`.
  now?: () => Date;
};

const TOP_LIMIT = 3;
const NOTABLE_LIMIT = 20;

export function generateDailySummariesForDate(
  db: SummaryDb,
  date: string,
  opts: GenerateOptions = {},
): GenerateResult {
  assertDateString(date);
  const now = opts.now ?? (() => new Date());

  const dayStart = utcDayStart(date);
  const dayEnd = utcDayStart(addDays(date, 1));

  // Snapshot of current stats for every known player. We pull this
  // once and reuse for both per-player and world rolls: far cheaper
  // than per-player queries when the roster is small.
  const statsRows = db.select().from(mcPlayerStats).all();
  const statsByLower = new Map<string, (typeof statsRows)[number]>();
  const statsByUuid = new Map<string, (typeof statsRows)[number]>();
  for (const row of statsRows) {
    if (row.mcUsernameLower) statsByLower.set(row.mcUsernameLower, row);
    statsByUuid.set(row.mcUuid, row);
  }

  // Pull every activity event in the UTC day window. Friends-and-
  // family scale: a single scan is cheaper than per-player drilldowns.
  const events = db
    .select()
    .from(activityEvents)
    .where(
      and(
        gte(activityEvents.ts, dayStart),
        lt(activityEvents.ts, dayEnd),
      ),
    )
    .all();

  // Group events by player (case-insensitive). Keep first-seen casing
  // so the recap renders the player's "real" name even if the
  // activity row has snapshot variants.
  type PlayerBucket = {
    mcUsername: string;
    mcUuid: string | null;
    sessions: number;
    deaths: number;
    advancements: DailyAdvancement[];
    notable: DailyNotableEvent[];
  };
  const playerBuckets = new Map<string, PlayerBucket>();
  let totalSessions = 0;
  let totalDeaths = 0;
  let totalAdvancements = 0;
  let totalBroadcasts = 0;
  const worldNotable: DailyNotableEvent[] = [];

  for (const event of events) {
    const payload = event.payloadJson
      ? safeJsonParse(event.payloadJson)
      : null;
    const lower = event.mcUsernameLower;
    const username = event.mcUsername ?? lower ?? "unknown";

    if (event.kind === "broadcast") {
      totalBroadcasts++;
      worldNotable.push({
        kind: event.kind,
        ts: event.ts.toISOString(),
        payload,
      });
      continue;
    }

    if (!lower) continue; // unattributed events are world-only

    let bucket = playerBuckets.get(lower);
    if (!bucket) {
      bucket = {
        mcUsername: username,
        mcUuid: event.mcUuid,
        sessions: 0,
        deaths: 0,
        advancements: [],
        notable: [],
      };
      playerBuckets.set(lower, bucket);
    }
    if (event.kind === "join") {
      bucket.sessions++;
      totalSessions++;
    } else if (event.kind === "death") {
      bucket.deaths++;
      const deathNotable: DailyNotableEvent = {
        kind: event.kind,
        ts: event.ts.toISOString(),
        payload: payload && typeof payload === "object"
          ? { ...(payload as Record<string, unknown>), mcUsername: bucket.mcUsername }
          : { mcUsername: bucket.mcUsername },
      };
      bucket.notable.push(deathNotable);
      worldNotable.push(deathNotable);
      totalDeaths++;
    } else if (event.kind === "advancement") {
      const key =
        payload && typeof payload === "object" && "key" in payload
          ? String((payload as { key: unknown }).key ?? "")
          : "";
      // Recipe unlocks are noise, not achievements — keep them out of the
      // recap counts and badge lists (matches the live feed + leaderboards).
      if (!isRecipeAdvancementKey(key)) {
        bucket.advancements.push({ key, ts: event.ts.toISOString() });
        totalAdvancements++;
      }
    }
  }

  // Look up yesterday's summary rows once so we can compute deltas.
  const yesterday = addDays(date, -1);
  const priorRows = db
    .select()
    .from(dailySummaries)
    .where(eq(dailySummaries.date, yesterday))
    .all();
  const priorByLower = new Map<string, PlayerSummary>();
  for (const row of priorRows) {
    if (!row.scope.startsWith("player:")) continue;
    const parsed = safeJsonParse(row.payloadJson);
    if (!isPlayerSummary(parsed)) continue;
    priorByLower.set(parsed.mcUsernameLower, parsed);
  }

  const playerSummaries: PlayerSummary[] = [];
  for (const [lower, bucket] of playerBuckets.entries()) {
    const stats = statsByLower.get(lower);
    const totals: DailyTotals = stats
      ? {
          playTimeTicks: stats.playTimeTicks,
          deaths: stats.deaths,
          mobKills: stats.mobKills,
          distanceCm: stats.distanceCm,
          blocksMined: stats.blocksMined,
        }
      : zeroTotals();
    const prior = priorByLower.get(lower);
    const deltas = prior ? subtractTotals(totals, prior.totals) : null;
    playerSummaries.push({
      date,
      scope: `player:${lower}`,
      mcUsername: bucket.mcUsername,
      mcUsernameLower: lower,
      mcUuid: bucket.mcUuid ?? stats?.mcUuid ?? null,
      totals,
      deltas,
      events: {
        sessionsCount: bucket.sessions,
        deathsCount: bucket.deaths,
        advancementsEarned: bucket.advancements,
        notableEvents: bucket.notable,
      },
    });
  }

  // World-level top lists derive from per-player rows we just built,
  // so the ranking matches what's stored in the player summaries.
  const topPlaytime = playerSummaries
    .map((s) => ({
      mcUsername: s.mcUsername,
      mcUsernameLower: s.mcUsernameLower,
      deltaTicks: s.deltas?.playTimeTicks ?? 0,
    }))
    .filter((entry) => entry.deltaTicks > 0)
    .sort((a, b) => b.deltaTicks - a.deltaTicks)
    .slice(0, TOP_LIMIT);

  const topAdvancements = playerSummaries
    .map((s) => ({
      mcUsername: s.mcUsername,
      mcUsernameLower: s.mcUsernameLower,
      count: s.events.advancementsEarned.length,
    }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, TOP_LIMIT);

  // Sort notable events newest-first and cap to keep the payload bounded.
  const sortedNotable = worldNotable
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0))
    .slice(0, NOTABLE_LIMIT);

  const worldSummary: WorldSummary = {
    date,
    scope: "world",
    activePlayerCount: playerSummaries.length,
    totalSessions,
    totalDeaths,
    totalAdvancements,
    totalBroadcasts,
    topPlaytime,
    topAdvancements,
    notableEvents: sortedNotable,
  };

  const writeAt = now();

  db.transaction((tx) => {
    tx.delete(dailySummaries).where(eq(dailySummaries.date, date)).run();
    tx.insert(dailySummaries)
      .values({
        date,
        scope: "world",
        payloadJson: JSON.stringify(worldSummary),
        generatedAt: writeAt,
      })
      .run();
    for (const summary of playerSummaries) {
      tx.insert(dailySummaries)
        .values({
          date,
          scope: summary.scope,
          payloadJson: JSON.stringify(summary),
          generatedAt: writeAt,
        })
        .run();
    }
  });

  return {
    date,
    playerSummariesWritten: playerSummaries.length,
    worldSummaryWritten: true,
    activePlayerCount: playerSummaries.length,
  };
}

// Bundle of rows for a single date, split by scope. Backs the /today
// page so the route can render the world recap plus every player row
// in one pass without N round-trips.
export type DailySummaryBundle = {
  date: string;
  world: WorldSummary | null;
  players: PlayerSummary[];
};

// A Chronicle is a read-time rollup of the durable daily summaries. Keeping
// the weekly shape derived means existing beacons gain it immediately and the
// daily scheduler remains the single source of truth for recap data.
export type ChroniclePlayer = {
  mcUsername: string;
  mcUsernameLower: string;
  mcUuid: string | null;
  activeDays: number;
  sessions: number;
  deaths: number;
  advancements: DailyAdvancement[];
  deltas: DailyTotals;
};

export type WeeklyChronicle = {
  weekStart: string;
  weekEnd: string;
  daysRecorded: number;
  activePlayerCount: number;
  totalSessions: number;
  totalDeaths: number;
  totalAdvancements: number;
  totalBroadcasts: number;
  players: ChroniclePlayer[];
  notableEvents: DailyNotableEvent[];
};

export function getWeeklyChronicle(
  db: SummaryDb,
  weekStart: string,
): WeeklyChronicle {
  assertDateString(weekStart);
  return aggregateWeeklyChronicle(
    Array.from({ length: 7 }, (_, offset) =>
      getDailySummariesForDate(db, addDays(weekStart, offset)),
    ),
    weekStart,
  );
}

/** Pure rollup used by the DB reader and focused unit tests. */
export function aggregateWeeklyChronicle(
  bundles: DailySummaryBundle[],
  weekStart: string,
): WeeklyChronicle {
  assertDateString(weekStart);
  const weekEnd = addDays(weekStart, 6);
  const inRange = bundles
    .filter((bundle) => bundle.date >= weekStart && bundle.date <= weekEnd)
    .sort((a, b) => a.date.localeCompare(b.date));
  const players = new Map<string, ChroniclePlayer>();
  const notableEvents: DailyNotableEvent[] = [];
  let totalSessions = 0;
  let totalDeaths = 0;
  let totalAdvancements = 0;
  let totalBroadcasts = 0;
  let daysRecorded = 0;

  for (const bundle of inRange) {
    if (bundle.world) {
      daysRecorded++;
      totalSessions += bundle.world.totalSessions;
      totalDeaths += bundle.world.totalDeaths;
      totalAdvancements += bundle.world.totalAdvancements;
      totalBroadcasts += bundle.world.totalBroadcasts;
      notableEvents.push(...bundle.world.notableEvents);
    }
    for (const daily of bundle.players) {
      let player = players.get(daily.mcUsernameLower);
      if (!player) {
        player = {
          mcUsername: daily.mcUsername,
          mcUsernameLower: daily.mcUsernameLower,
          mcUuid: daily.mcUuid,
          activeDays: 0,
          sessions: 0,
          deaths: 0,
          advancements: [],
          deltas: zeroTotals(),
        };
        players.set(daily.mcUsernameLower, player);
      }
      player.mcUsername = daily.mcUsername;
      player.mcUuid ??= daily.mcUuid;
      player.activeDays++;
      player.sessions += daily.events.sessionsCount;
      player.deaths += daily.events.deathsCount;
      player.advancements.push(
        ...daily.events.advancementsEarned.filter(
          (advancement) => !isRecipeAdvancementKey(advancement.key),
        ),
      );
      if (daily.deltas) addTotals(player.deltas, daily.deltas);
    }
  }

  const rankedPlayers = [...players.values()].sort((a, b) => {
    if (b.deltas.playTimeTicks !== a.deltas.playTimeTicks) {
      return b.deltas.playTimeTicks - a.deltas.playTimeTicks;
    }
    if (b.advancements.length !== a.advancements.length) {
      return b.advancements.length - a.advancements.length;
    }
    return a.mcUsername.localeCompare(b.mcUsername);
  });

  notableEvents.sort((a, b) => b.ts.localeCompare(a.ts));
  return {
    weekStart,
    weekEnd,
    daysRecorded,
    activePlayerCount: rankedPlayers.length,
    totalSessions,
    totalDeaths,
    totalAdvancements,
    totalBroadcasts,
    players: rankedPlayers,
    notableEvents: notableEvents.slice(0, 24),
  };
}

export function getDailySummariesForDate(
  db: SummaryDb,
  date: string,
): DailySummaryBundle {
  assertDateString(date);
  const rows = db
    .select()
    .from(dailySummaries)
    .where(eq(dailySummaries.date, date))
    .all();
  let world: WorldSummary | null = null;
  const players: PlayerSummary[] = [];
  for (const row of rows) {
    const parsed = safeJsonParse(row.payloadJson);
    if (!parsed || typeof parsed !== "object") continue;
    if (row.scope === "world") {
      world = parsed as WorldSummary;
    } else if (row.scope.startsWith("player:")) {
      players.push(parsed as PlayerSummary);
    }
  }
  // Sort players by playtime delta desc, with advancement count as
  // tiebreaker. Keeps the page deterministic and surfaces the most
  // active players first.
  players.sort((a, b) => {
    const ad = a.deltas?.playTimeTicks ?? 0;
    const bd = b.deltas?.playTimeTicks ?? 0;
    if (bd !== ad) return bd - ad;
    return (
      b.events.advancementsEarned.length - a.events.advancementsEarned.length
    );
  });
  return { date, world, players };
}

export function getDailySummary(
  db: SummaryDb,
  args: { date: string; scope: string },
): DailySummary | null {
  const row = db
    .select()
    .from(dailySummaries)
    .where(
      and(eq(dailySummaries.date, args.date), eq(dailySummaries.scope, args.scope)),
    )
    .get();
  if (!row) return null;
  const parsed = safeJsonParse(row.payloadJson);
  if (!parsed || typeof parsed !== "object") return null;
  return parsed as DailySummary;
}

export type ListDailyDatesOptions = { limit?: number };

// Returns dates with at least one summary row, newest first. Backs
// the "All summaries" archive.
export function listDailySummaryDates(
  db: SummaryDb,
  opts: ListDailyDatesOptions = {},
): string[] {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 365);
  const rows = db
    .selectDistinct({ date: dailySummaries.date })
    .from(dailySummaries)
    .orderBy(dailySummaries.date)
    .all();
  // SELECT DISTINCT … ORDER BY ASC then reverse to keep the SQL
  // predictable across drivers; Drizzle's `desc(date)` with text
  // collation occasionally trips on YYYY-MM-DD without locale hints.
  return rows.map((r) => r.date).reverse().slice(0, limit);
}

// Streak helper (lives next to the daily-row data so the bucketing
// logic stays in one place; the UI just renders the number).
//
// "Active day streak" = consecutive UTC dates, ending today (or
// yesterday if today's row hasn't been written yet), where a player
// summary exists for the player. Returns 0 when no such row exists.
export function computeStreakFromDailySummaries(
  db: SummaryDb,
  args: { mcUsernameLower: string; today: string },
): number {
  assertDateString(args.today);
  const lower = args.mcUsernameLower.toLowerCase();
  const scope = `player:${lower}`;
  // Pull only this player's recent rows, newest first, capped at a
  // reasonable streak ceiling so the scan is bounded.
  const rows = db
    .select({ date: dailySummaries.date })
    .from(dailySummaries)
    .where(eq(dailySummaries.scope, scope))
    .all()
    .map((r) => r.date)
    .sort()
    .reverse();
  if (rows.length === 0) return 0;

  // Anchor: most recent date that's <= today. (Today's row may not
  // exist yet; yesterday's might be the latest.)
  let cursor = rows[0]!;
  if (cursor > args.today) {
    // Only happens with a manual regen for a future date: defensive,
    // unreachable in practice.
    return 0;
  }
  if (cursor < addDays(args.today, -1)) {
    // Most recent activity is older than yesterday → streak broken.
    return 0;
  }

  let streak = 0;
  for (const date of rows) {
    if (date === cursor) {
      streak++;
      cursor = addDays(cursor, -1);
      continue;
    }
    break;
  }
  return streak;
}

function isPlayerSummary(value: unknown): value is PlayerSummary {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.scope === "string" &&
    v.scope.toString().startsWith("player:") &&
    typeof v.mcUsernameLower === "string" &&
    typeof v.totals === "object"
  );
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function zeroTotals(): DailyTotals {
  return {
    playTimeTicks: 0,
    deaths: 0,
    mobKills: 0,
    distanceCm: 0,
    blocksMined: 0,
  };
}

function subtractTotals(today: DailyTotals, yesterday: DailyTotals): DailyTotals {
  return {
    playTimeTicks: today.playTimeTicks - yesterday.playTimeTicks,
    deaths: today.deaths - yesterday.deaths,
    mobKills: today.mobKills - yesterday.mobKills,
    distanceCm: today.distanceCm - yesterday.distanceCm,
    blocksMined: today.blocksMined - yesterday.blocksMined,
  };
}

function addTotals(target: DailyTotals, addition: DailyTotals): void {
  target.playTimeTicks += Math.max(0, addition.playTimeTicks);
  target.deaths += Math.max(0, addition.deaths);
  target.mobKills += Math.max(0, addition.mobKills);
  target.distanceCm += Math.max(0, addition.distanceCm);
  target.blocksMined += Math.max(0, addition.blocksMined);
}

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
function assertDateString(date: string): void {
  if (!DATE_REGEX.test(date)) {
    throw new Error(`expected YYYY-MM-DD date, got ${JSON.stringify(date)}`);
  }
}

export function utcDayStart(date: string): Date {
  assertDateString(date);
  return new Date(`${date}T00:00:00.000Z`);
}

export function addDays(date: string, delta: number): string {
  const d = utcDayStart(date);
  d.setUTCDate(d.getUTCDate() + delta);
  return formatUtcDate(d);
}

export function formatUtcDate(date: Date): string {
  const y = date.getUTCFullYear().toString().padStart(4, "0");
  const m = (date.getUTCMonth() + 1).toString().padStart(2, "0");
  const d = date.getUTCDate().toString().padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Monday-based UTC week key used by Chronicle URLs and archive grouping. */
export function startOfUtcWeek(date: string): string {
  const d = utcDayStart(date);
  const mondayOffset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - mondayOffset);
  return formatUtcDate(d);
}

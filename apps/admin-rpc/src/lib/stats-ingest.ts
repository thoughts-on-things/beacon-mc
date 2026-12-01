// Scans Minecraft player stats JSON (`<world>/stats/*.json` on 1.21-era
// worlds, `<world>/players/stats/*.json` on 26.1+) and UPSERTs a single
// `mc_player_stats` row per player. Backs the leaderboards.
//
// Idempotency contract: re-running over an unchanged directory leaves
// row counts and column values unchanged. Re-running after the file
// mutates (e.g. the player gained playtime) updates the row in place
//: the snapshot table never accumulates stale rows.
//
// We mirror `advancement-ingest.ts`'s simplicity: no per-file mtime
// cache. The file set is one-per-player and the writes are cheap.
//
// Mojang's stats schema (vanilla / Paper 1.21.x and 26.x):
//   {
//     "stats": {
//       "minecraft:custom":  { "minecraft:play_time": <ticks>,
//                              "minecraft:deaths":    <count>,
//                              "minecraft:mob_kills": <count>,
//                              "minecraft:walk_one_cm": <cm>,
//                              "minecraft:sprint_one_cm": <cm>,
//                              ... },
//       "minecraft:mined":   { "<block>": <count>, ... },
//       "minecraft:killed":  { "<entity>": <count>, ... },
//       ...
//     },
//     "DataVersion": <int>
//   }

import { promises as fs } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { mcPlayerPresence, mcPlayerStats } from "@beacon/shared/db";
import type { DB } from "../db/client.js";
import { normalizeUuid } from "./advancement-ingest.js";

// Distance counters in `minecraft:custom` are reported in cm. We sum
// the on-foot variants ("how far did this player travel under their
// own power"): boats / minecarts / horses are deliberately excluded
// so leaderboards reward exploration, not vehicle abuse.
const DISTANCE_KEYS = [
  "minecraft:walk_one_cm",
  "minecraft:sprint_one_cm",
  "minecraft:crouch_one_cm",
  "minecraft:swim_one_cm",
  "minecraft:climb_one_cm",
  "minecraft:fly_one_cm",
  "minecraft:walk_under_water_one_cm",
  "minecraft:walk_on_water_one_cm",
] as const;

export type ParsedStatsFile = {
  mcUuid: string;
  playTimeTicks: number;
  deaths: number;
  mobKills: number;
  distanceCm: number;
  blocksMined: number;
};

export function parseStatsJson(uuid: string, raw: unknown): ParsedStatsFile {
  const empty: ParsedStatsFile = {
    mcUuid: uuid,
    playTimeTicks: 0,
    deaths: 0,
    mobKills: 0,
    distanceCm: 0,
    blocksMined: 0,
  };
  if (!raw || typeof raw !== "object") return empty;
  const stats = (raw as { stats?: unknown }).stats;
  if (!stats || typeof stats !== "object") return empty;

  const custom = pickBucket(stats, "minecraft:custom");
  const mined = pickBucket(stats, "minecraft:mined");
  const killed = pickBucket(stats, "minecraft:killed");

  return {
    mcUuid: uuid,
    // `play_time` was renamed from `play_one_minute` in 1.17. We accept
    // both so older worlds upgraded in place still report sensible
    // numbers: Mojang dropped the legacy key but Paper kept reading
    // it through the data-fixer for a while.
    playTimeTicks:
      pickCount(custom, "minecraft:play_time") ||
      pickCount(custom, "minecraft:play_one_minute"),
    deaths: pickCount(custom, "minecraft:deaths"),
    mobKills: pickCount(custom, "minecraft:mob_kills") || sumBucket(killed),
    distanceCm: DISTANCE_KEYS.reduce(
      (acc, key) => acc + pickCount(custom, key),
      0,
    ),
    blocksMined: sumBucket(mined),
  };
}

function pickBucket(
  stats: object,
  key: string,
): Record<string, unknown> | null {
  const value = (stats as Record<string, unknown>)[key];
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function pickCount(
  bucket: Record<string, unknown> | null,
  key: string,
): number {
  if (!bucket) return 0;
  const v = bucket[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function sumBucket(bucket: Record<string, unknown> | null): number {
  if (!bucket) return 0;
  let total = 0;
  for (const v of Object.values(bucket)) {
    if (typeof v === "number" && Number.isFinite(v)) total += v;
  }
  return total;
}

// `<player-uuid>.json`. Rejects swap files, partial writes, etc.
const STATS_FILENAME = /^([0-9a-fA-F-]{32,36})\.json$/;

export type ScanStatsOptions = {
  db: DB;
  statsDir: string;
  now?: () => Date;
};

export type ScanStatsStats = {
  filesScanned: number;
  filesSkipped: number;
  rowsUpserted: number;
};

export async function scanStats(opts: ScanStatsOptions): Promise<ScanStatsStats> {
  const now = opts.now ?? (() => new Date());
  const stats: ScanStatsStats = {
    filesScanned: 0,
    filesSkipped: 0,
    rowsUpserted: 0,
  };

  let entries: string[];
  try {
    entries = await fs.readdir(opts.statsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return stats;
    throw err;
  }

  for (const entry of entries) {
    const match = STATS_FILENAME.exec(entry);
    if (!match) {
      stats.filesSkipped++;
      continue;
    }
    const uuid = normalizeUuid(match[1]!);
    const filePath = path.join(opts.statsDir, entry);
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(filePath, "utf8"));
    } catch {
      stats.filesSkipped++;
      continue;
    }

    stats.filesScanned++;
    const parsed = parseStatsJson(uuid, raw);
    const presenceRow = await lookupUsernameLower(opts.db, uuid);

    upsertPlayerStats(opts.db, parsed, presenceRow, now());
    stats.rowsUpserted++;
  }

  return stats;
}

function upsertPlayerStats(
  db: DB,
  parsed: ParsedStatsFile,
  mcUsernameLower: string | null,
  now: Date,
): void {
  // SQLite UPSERT keyed on the PK. Re-scanning the same file produces
  // the same row values; mutating the file produces an updated row.
  // Either way: row count stays at exactly one per uuid.
  db.insert(mcPlayerStats)
    .values({
      mcUuid: parsed.mcUuid,
      mcUsernameLower: mcUsernameLower,
      playTimeTicks: parsed.playTimeTicks,
      deaths: parsed.deaths,
      mobKills: parsed.mobKills,
      distanceCm: parsed.distanceCm,
      blocksMined: parsed.blocksMined,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: mcPlayerStats.mcUuid,
      set: {
        mcUsernameLower: sql`excluded.mc_username_lower`,
        playTimeTicks: sql`excluded.play_time_ticks`,
        deaths: sql`excluded.deaths`,
        mobKills: sql`excluded.mob_kills`,
        distanceCm: sql`excluded.distance_cm`,
        blocksMined: sql`excluded.blocks_mined`,
        updatedAt: sql`excluded.updated_at`,
      },
    })
    .run();
}

async function lookupUsernameLower(
  db: DB,
  uuid: string,
): Promise<string | null> {
  // UUID may be hyphenated or stripped depending on which Mojang surface
  // wrote it; presence rows from RCON are canonical hyphenated, but old
  // rows may differ. Try both shapes.
  const candidates = [uuid, uuid.replace(/-/g, "")];
  for (const candidate of candidates) {
    const row = db
      .select({ mcUsernameLower: mcPlayerPresence.mcUsernameLower })
      .from(mcPlayerPresence)
      .where(eq(mcPlayerPresence.mcUuid, candidate))
      .get();
    if (row) return row.mcUsernameLower;
  }
  return null;
}

export type StatsIngestor = {
  tick: () => Promise<ScanStatsStats>;
  stop: () => void;
};

export type StartStatsIngestorOptions = {
  db: DB;
  // Function so the active world's LEVEL is re-resolved each tick: a
  // `worlds.activate` swap that changes LEVEL takes effect on the next
  // poll without restarting admin-rpc. Returning null skips the tick.
  statsDir: string | (() => string | null);
  // Default 60s: stats files only change when the player does
  // something tracked (every few seconds while online, never when
  // offline). Faster polling buys nothing.
  pollIntervalMs?: number;
  onError?: (err: unknown) => void;
};

export function startStatsIngestor(
  opts: StartStatsIngestorOptions,
): StatsIngestor {
  const interval = opts.pollIntervalMs ?? 60_000;
  let stopped = false;
  let running = false;

  const resolveDir = (): string | null => {
    if (typeof opts.statsDir === "function") return opts.statsDir();
    return opts.statsDir;
  };

  const tick = async (): Promise<ScanStatsStats> => {
    const dir = resolveDir();
    if (!dir) {
      return { filesScanned: 0, filesSkipped: 0, rowsUpserted: 0 };
    }
    return scanStats({ db: opts.db, statsDir: dir });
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
  console.warn(`[stats-ingest] tick failed: ${msg}`);
}

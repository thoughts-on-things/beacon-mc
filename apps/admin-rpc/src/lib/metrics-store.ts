// Persistence + range queries for the performance time series. The sampler
// (metrics-sampler.ts) writes one raw point per tick and keeps the current
// 5-minute rollup bucket fresh; this module owns the SQL and the pure
// down-sampling math so both can be unit-tested without a live server.
//
// Aggregation rule (shared by rollup-building and range bucketing): headline
// values are averaged, but the metrics where the worst case is what an admin
// cares about keep the bucket's extreme — `msptMin`/`msptMax` and the peak
// player count. A null is "no reading" and is excluded from the average; a
// bucket with no readings for a metric stays null rather than collapsing to 0.

import { and, eq, gte, lt, sql } from "drizzle-orm";
import {
  serverMetricRollups,
  serverMetricSamples,
  settings,
} from "@beacon/shared/db";
import {
  METRIC_RANGE_PLANS,
  METRIC_RAW_RETENTION_MS,
  METRIC_ROLLUP_BUCKET_MS,
  METRIC_ROLLUP_RETENTION_MS,
  METRIC_WORLD_LOAD_STALE_MS,
  type MetricRange,
  type MetricSample,
  type ServerMetrics,
  type WorldLoadSnapshot,
} from "@beacon/shared/server-metrics";
import type { DB } from "../db/client.js";

// Latest world-load snapshot lives in the generic `settings` table (a "right
// now" value, not a time series), keyed here.
const WORLD_LOAD_KEY = "perf.world_load";

/** A raw row carries the same fields as a `MetricSample` but keys the time
 *  column `ts`; rollups key it `bucketTs`. Both normalise to `t`. */
type Row = Record<string, number | null>;

function rowToSample(row: Row, timeKey: "ts" | "bucketTs"): MetricSample {
  return {
    t: row[timeKey] ?? 0,
    tps1: row.tps1 ?? null,
    tps5: row.tps5 ?? null,
    tps15: row.tps15 ?? null,
    msptAvg: row.msptAvg ?? null,
    msptMin: row.msptMin ?? null,
    msptMax: row.msptMax ?? null,
    cpuPercent: row.cpuPercent ?? null,
    memUsedBytes: row.memUsedBytes ?? null,
    memLimitBytes: row.memLimitBytes ?? null,
    netRxBytesPerSec: row.netRxBytesPerSec ?? null,
    netTxBytesPerSec: row.netTxBytesPerSec ?? null,
    playersOnline: row.playersOnline ?? null,
    playersMax: row.playersMax ?? null,
    pingMs: row.pingMs ?? null,
    entitiesTotal: row.entitiesTotal ?? null,
  };
}

/* ── pure aggregation ──────────────────────────────────────────────────── */

function mean(values: Array<number | null>): number | null {
  const ns = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (ns.length === 0) return null;
  return ns.reduce((a, b) => a + b, 0) / ns.length;
}
function meanInt(values: Array<number | null>): number | null {
  const m = mean(values);
  return m == null ? null : Math.round(m);
}
function minOf(values: Array<number | null>): number | null {
  const ns = values.filter((v): v is number => v != null && Number.isFinite(v));
  return ns.length ? Math.min(...ns) : null;
}
function maxOf(values: Array<number | null>): number | null {
  const ns = values.filter((v): v is number => v != null && Number.isFinite(v));
  return ns.length ? Math.max(...ns) : null;
}
function lastOf(values: Array<number | null>): number | null {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    if (v != null && Number.isFinite(v)) return v;
  }
  return null;
}

function round1(v: number | null): number | null {
  return v == null ? null : Math.round(v * 10) / 10;
}

/** Collapse many samples into one point stamped at `t`. Exported for tests
 *  and reused by both rollup-building and range down-sampling. */
export function aggregateSamples(
  samples: MetricSample[],
  t: number,
): MetricSample {
  const col = <K extends keyof MetricSample>(k: K) =>
    samples.map((s) => s[k] as number | null);
  return {
    t,
    tps1: round1(mean(col("tps1"))),
    tps5: round1(mean(col("tps5"))),
    tps15: round1(mean(col("tps15"))),
    msptAvg: round1(mean(col("msptAvg"))),
    msptMin: round1(minOf(col("msptMin"))),
    msptMax: round1(maxOf(col("msptMax"))),
    cpuPercent: round1(mean(col("cpuPercent"))),
    memUsedBytes: meanInt(col("memUsedBytes")),
    memLimitBytes: lastOf(col("memLimitBytes")),
    netRxBytesPerSec: meanInt(col("netRxBytesPerSec")),
    netTxBytesPerSec: meanInt(col("netTxBytesPerSec")),
    playersOnline: meanInt(col("playersOnline")),
    playersMax: maxOf(col("playersMax")),
    pingMs: meanInt(col("pingMs")),
    entitiesTotal: meanInt(col("entitiesTotal")),
  };
}

/** Down-sample an ordered series into at most `targetPoints` evenly-spaced
 *  points over [fromTs, toTs]. Slots with no samples are dropped (we never
 *  invent a point); a steadily-running sampler fills every slot, so the
 *  common case stays evenly spaced. Each emitted point is stamped at its
 *  slot's start so the newest point lands at `toTs` ("now"). */
export function bucketSeries(
  samples: MetricSample[],
  fromTs: number,
  toTs: number,
  targetPoints: number,
): MetricSample[] {
  if (samples.length <= targetPoints) return samples;
  const span = Math.max(1, toTs - fromTs);
  const slotMs = span / targetPoints;
  const out: MetricSample[] = [];
  let slot = 0;
  let bucket: MetricSample[] = [];
  for (const s of samples) {
    const idx = Math.min(targetPoints - 1, Math.floor((s.t - fromTs) / slotMs));
    if (idx !== slot && bucket.length) {
      out.push(aggregateSamples(bucket, fromTs + slot * slotMs));
      bucket = [];
    }
    slot = idx;
    bucket.push(s);
  }
  if (bucket.length) out.push(aggregateSamples(bucket, fromTs + slot * slotMs));
  return out;
}

/* ── writes ────────────────────────────────────────────────────────────── */

/** Persist one raw sample. `t` becomes the `ts` primary key; a same-ms
 *  collision (shouldn't happen at a 5s cadence) overwrites. */
export function insertSample(db: DB, sample: MetricSample): void {
  const { t, ...rest } = sample;
  db.insert(serverMetricSamples)
    .values({ ts: t, ...rest })
    .onConflictDoUpdate({ target: serverMetricSamples.ts, set: rest })
    .run();
}

/** Recompute and upsert the 5-minute rollup bucket that `nowMs` falls in,
 *  from the raw rows already in that window. Called every tick so the
 *  in-progress bucket stays current; cheap (≤ ~60 raw rows). */
export function upsertCurrentRollup(db: DB, nowMs: number): void {
  const bucketTs = Math.floor(nowMs / METRIC_ROLLUP_BUCKET_MS) *
    METRIC_ROLLUP_BUCKET_MS;
  const rows = db
    .select()
    .from(serverMetricSamples)
    .where(
      and(
        gte(serverMetricSamples.ts, bucketTs),
        lt(serverMetricSamples.ts, bucketTs + METRIC_ROLLUP_BUCKET_MS),
      ),
    )
    .all() as Row[];
  if (rows.length === 0) return;
  const agg = aggregateSamples(
    rows.map((r) => rowToSample(r, "ts")),
    bucketTs,
  );
  const { t: _t, ...rest } = agg;
  const values = { bucketTs, ...rest, sampleCount: rows.length };
  db.insert(serverMetricRollups)
    .values(values)
    .onConflictDoUpdate({
      target: serverMetricRollups.bucketTs,
      set: { ...rest, sampleCount: rows.length },
    })
    .run();
}

/** Drop raw points past the raw retention and rollups past theirs. */
export function pruneMetrics(db: DB, nowMs: number): void {
  db.delete(serverMetricSamples)
    .where(lt(serverMetricSamples.ts, nowMs - METRIC_RAW_RETENTION_MS))
    .run();
  db.delete(serverMetricRollups)
    .where(
      lt(serverMetricRollups.bucketTs, nowMs - METRIC_ROLLUP_RETENTION_MS),
    )
    .run();
}

/** Persist the latest world-load snapshot (overwrites the single row). */
export function setWorldLoad(db: DB, snap: WorldLoadSnapshot): void {
  const valueJson = JSON.stringify(snap);
  db.insert(settings)
    .values({ key: WORLD_LOAD_KEY, valueJson, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: settings.key,
      set: { valueJson, updatedAt: new Date() },
    })
    .run();
}

/* ── reads ─────────────────────────────────────────────────────────────── */

function getWorldLoad(db: DB): WorldLoadSnapshot | null {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, WORLD_LOAD_KEY))
    .get();
  if (!row) return null;
  try {
    return JSON.parse(row.valueJson) as WorldLoadSnapshot;
  } catch {
    return null;
  }
}

/** Drop a world-load snapshot that's no longer current. The snapshot is the only
 *  source for the panel's entity/dimension/item readout, and it's refreshed only
 *  when an entity scan runs — which the sampler skips on a struggling server
 *  (load gate) or when RCON is down. Past the stale window, returning it would
 *  let the panel show the last healthy counts as if live, masking the very lag
 *  the gate exists to flag. Pure for unit testing. */
export function freshWorldLoad(
  snap: WorldLoadSnapshot | null,
  now: number,
): WorldLoadSnapshot | null {
  if (!snap) return null;
  return now - snap.at <= METRIC_WORLD_LOAD_STALE_MS ? snap : null;
}

function newestSampleAt(db: DB): number | null {
  const row = db
    .select({ max: sql<number | null>`max(${serverMetricSamples.ts})` })
    .from(serverMetricSamples)
    .get();
  return row?.max ?? null;
}

/** Read one range, down-sampled to a light point count. `ctx` carries the
 *  loader facts the verb already resolved so this stays a pure DB read. */
export function queryMetrics(
  db: DB,
  range: MetricRange,
  ctx: { tpsSupported: boolean; loaderLabel: string; now?: number },
): ServerMetrics {
  const plan = METRIC_RANGE_PLANS[range];
  const now = ctx.now ?? Date.now();
  const fromTs = now - plan.windowMs;

  let raw: MetricSample[];
  if (plan.resolution === "rollup") {
    const rows = db
      .select()
      .from(serverMetricRollups)
      .where(gte(serverMetricRollups.bucketTs, fromTs))
      .orderBy(serverMetricRollups.bucketTs)
      .all() as Row[];
    raw = rows.map((r) => rowToSample(r, "bucketTs"));
  } else {
    const rows = db
      .select()
      .from(serverMetricSamples)
      .where(gte(serverMetricSamples.ts, fromTs))
      .orderBy(serverMetricSamples.ts)
      .all() as Row[];
    raw = rows.map((r) => rowToSample(r, "ts"));
  }

  const samples = bucketSeries(raw, fromTs, now, plan.targetPoints);

  return {
    range,
    resolution: plan.resolution,
    stepMs: plan.stepMs,
    samples,
    tpsSupported: ctx.tpsSupported,
    loaderLabel: ctx.loaderLabel,
    newestSampleAt: newestSampleAt(db),
    worldLoad: freshWorldLoad(getWorldLoad(db), now),
  };
}

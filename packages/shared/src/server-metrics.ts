// Time-series performance telemetry for the admin `/admin/server/performance`
// console. Sampled at a fixed cadence by the admin-rpc metrics sampler and
// persisted to SQLite (raw + 5-minute rollups) so the dashboard can show real
// history that survives restarts, not just a point-in-time snapshot.
//
// Mirrors the nullability discipline of `server-performance`: every metric is
// independently nullable so a point sampled while RCON was down still carries
// its Docker stats (and vice versa). A null is rendered as an explicit gap,
// never as a fabricated zero.

/** Selectable history windows on the performance console. */
export const METRIC_RANGES = ["live", "1h", "6h", "24h", "7d"] as const;
export type MetricRange = (typeof METRIC_RANGES)[number];

/** Which storage tier answered a range query. `raw` = high-resolution
 *  per-tick samples; `rollup` = 5-minute aggregates for long windows. */
export type MetricResolution = "raw" | "rollup";

/** One point on every time series. `t` is the sample time (ms epoch); for a
 *  rollup point it is the bucket's start. */
export type MetricSample = {
  t: number;
  /** Ticks/sec over the last 1 / 5 / 15 min (Paper `tps`). Null on vanilla,
   *  mod loaders, or while RCON is unreachable. */
  tps1: number | null;
  tps5: number | null;
  tps15: number | null;
  /** Milliseconds per tick over the most recent window (Paper `mspt`). */
  msptAvg: number | null;
  msptMin: number | null;
  msptMax: number | null;
  /** Container CPU utilisation, percent (may exceed 100 across cores). */
  cpuPercent: number | null;
  /** Container working-set memory and its limit, bytes. This is the OS view
   *  of the process (RSS), not the JVM heap: the MC container runs no metrics
   *  agent, so heap/GC detail is intentionally out of reach here. */
  memUsedBytes: number | null;
  memLimitBytes: number | null;
  /** Container network throughput, bytes/sec, derived from the delta between
   *  consecutive cumulative counter reads. Null on the first sample or after a
   *  counter reset (container restart). */
  netRxBytesPerSec: number | null;
  netTxBytesPerSec: number | null;
  /** Players online and the server's max slots, from the server-list ping. */
  playersOnline: number | null;
  playersMax: number | null;
  /** Server-list ping round-trip from admin-rpc, milliseconds. */
  pingMs: number | null;
  /** Total loaded, ticking entities across all dimensions. Counted over RCON
   *  with the vanilla scoreboard trick at a slower cadence than the rest, so
   *  most raw points carry null here and only the entity-tick points have a
   *  value (rollups average the measured ones). Null when the count couldn't
   *  be read (RCON down, or a loader without the vanilla command set). */
  entitiesTotal: number | null;
};

/** Per-dimension slice of the latest world-load read. */
export type WorldLoadDimension = {
  /** Canonical dimension id, e.g. `minecraft:overworld`. */
  dimension: string;
  entities: number;
  items: number;
};

/** Latest entity/world-load snapshot, refreshed by the sampler on its slower
 *  entity cadence and surfaced alongside the time series. Separate from the
 *  per-point series because the by-dimension breakdown is a "right now" view,
 *  not something we chart over time. `chunksLoaded` stays null: no
 *  loader-agnostic command exposes the live loaded-chunk set (that needs
 *  spark or a plugin). */
export type WorldLoadSnapshot = {
  at: number;
  entitiesTotal: number;
  itemsTotal: number;
  byDimension: WorldLoadDimension[];
  chunksLoaded: number | null;
};

/** Result of a `system.metrics` range query. */
export type ServerMetrics = {
  range: MetricRange;
  resolution: MetricResolution;
  /** Nominal spacing between points for this range, ms. */
  stepMs: number;
  /** Oldest → newest. Empty when the sampler has not yet written any points
   *  for this window (fresh deploy): the UI shows "history is still
   *  collecting" rather than a fabricated flat line. */
  samples: MetricSample[];
  /** True when the active loader exposes Paper's `tps`/`mspt` (plugin
   *  loaders). When false the tick panels render a "requires Paper" gate. */
  tpsSupported: boolean;
  loaderLabel: string;
  /** ms epoch of the newest persisted sample anywhere, or null if none. Lets
   *  the UI tell "sampler is running, this window is just empty" apart from
   *  "sampler has never run". */
  newestSampleAt: number | null;
  /** Latest entity/world-load read (the "right now" breakdown). Null until the
   *  first entity sample, or when entity counting isn't available. */
  worldLoad: WorldLoadSnapshot | null;
};

/** Per-range query plan: how far back to read, which tier, and the nominal
 *  step. `targetPoints` caps how many points a range query returns so a wide
 *  window stays light to transfer and cheap to draw — the query buckets down
 *  to roughly this many. Kept here (not in the sampler) so the web client can
 *  size its live ring buffer and axes from the same source of truth. */
export const METRIC_RANGE_PLANS: Record<
  MetricRange,
  {
    label: string;
    windowMs: number;
    resolution: MetricResolution;
    stepMs: number;
    targetPoints: number;
    /** Axis tick labels, oldest → newest, for the stream chart. */
    axis: string[];
  }
> = {
  live: {
    label: "Live",
    windowMs: 30 * 60_000,
    resolution: "raw",
    stepMs: 5_000,
    targetPoints: 180,
    axis: ["-30m", "-20m", "-10m", "now"],
  },
  "1h": {
    label: "1H",
    windowMs: 60 * 60_000,
    resolution: "raw",
    stepMs: 30_000,
    targetPoints: 120,
    axis: ["-60m", "-45m", "-30m", "-15m", "now"],
  },
  "6h": {
    label: "6H",
    windowMs: 6 * 60 * 60_000,
    resolution: "raw",
    stepMs: 180_000,
    targetPoints: 120,
    axis: ["-6h", "-4h", "-2h", "now"],
  },
  "24h": {
    label: "24H",
    windowMs: 24 * 60 * 60_000,
    resolution: "rollup",
    stepMs: 300_000,
    targetPoints: 144,
    axis: ["-24h", "-18h", "-12h", "-6h", "now"],
  },
  "7d": {
    label: "7D",
    windowMs: 7 * 24 * 60 * 60_000,
    resolution: "rollup",
    stepMs: 3_600_000,
    targetPoints: 168,
    axis: ["-7d", "-5d", "-3d", "-1d", "now"],
  },
};

/** The cadence the sampler writes raw points at, ms. The live ring buffer and
 *  the client poll interval key off this. Overridable via
 *  `METRICS_SAMPLE_INTERVAL_MS` in admin-rpc. */
export const METRIC_SAMPLE_INTERVAL_MS = 5_000;
/** Entity load is counted every Nth sample (≈30s at the default cadence), not
 *  every tick: each count scans all entities over RCON, which is itself load —
 *  the last thing a struggling server needs sampled at 1 Hz. */
export const METRIC_ENTITY_SAMPLE_EVERY = 6;
/** Skip that entity count when the latest tick-health read shows average MSPT at
 *  or over the 50ms tick budget (the server is no longer comfortably holding 20
 *  TPS across the last 5s). The count enumerates every entity per dimension on
 *  the main thread, so feeding it a server that's already failing to keep up
 *  only deepens the hole — a gap in `entitiesTotal` for that cycle is the better
 *  trade. A loader without Paper's `mspt` reports null and is never gated here.
 *  Telemetry stays full right up to the budget, where protecting ticks wins. */
export const METRIC_ENTITY_SKIP_MSPT_MS = 50;
/** A world-load snapshot is refreshed once per entity sample (~30s at the
 *  default cadence). Readers treat it as stale past this window — long enough to
 *  ride out a couple of skipped or again-failed scans (the load gate above, or
 *  an RCON blip) without flapping, short enough that the admin panel stops
 *  presenting the last healthy entity/dimension counts as a current reading once
 *  the count has genuinely stopped advancing. */
export const METRIC_WORLD_LOAD_STALE_MS =
  METRIC_SAMPLE_INTERVAL_MS * METRIC_ENTITY_SAMPLE_EVERY * 3;
/** Rollup bucket width, ms. Long windows read from these aggregates. */
export const METRIC_ROLLUP_BUCKET_MS = 5 * 60_000;
/** Retention: raw points kept this long, rollups kept much longer. A little
 *  over the widest raw window (6h) so the 6H view keeps its tail instead of
 *  losing the oldest minute to a prune that lands mid-render. */
export const METRIC_RAW_RETENTION_MS = 7 * 60 * 60_000;
export const METRIC_ROLLUP_RETENTION_MS = 30 * 24 * 60 * 60_000;

// Background performance sampler. Once a tick (~5s) it reads tick health from
// the server console, container resources over the Docker socket, and player/ping over a
// server-list ping, derives network throughput from the delta against the
// previous read, and persists one raw point (plus a refreshed 5-minute
// rollup) so /admin/server/performance has real history that survives a
// restart. Always running, like the backup/summary schedulers: history only
// accrues if we sample even when nobody is watching.
//
// Every source is wrapped independently: a sample taken while the server is down
// still records Docker stats, and one taken while Docker is unreachable still
// records tick health. The tick never throws — a bad read becomes nulls.

import type { MetricSample } from "@beacon/shared/server-metrics";
import {
  METRIC_ENTITY_SAMPLE_EVERY,
  METRIC_ENTITY_SKIP_MSPT_MS,
  METRIC_SAMPLE_INTERVAL_MS,
} from "@beacon/shared/server-metrics";
import type { ContainerResources } from "@beacon/shared/server-performance";
import { loaderSupports } from "@beacon/shared/server-loader";
import { gameServer, type CommandRunner } from "./server/index.js";
import { readMspt, readTps } from "./server/tick-metrics.js";
import { createDockerClient } from "./docker.js";
import { queryMinecraftStatus } from "./minecraft-status.js";
import { getLiveLoader } from "./live-container-env.js";
import { collectEntityLoad, ensureEntityObjective } from "./entity-load.js";
import {
  insertSample,
  pruneMetrics,
  setWorldLoad,
  upsertCurrentRollup,
} from "./metrics-store.js";
import type { DB } from "../db/client.js";
import { isSmartSleepActive } from "./smart-sleep.js";

/** Cumulative network counters carried between ticks so we can turn Docker's
 *  monotonic byte totals into a per-second rate. */
export type NetCounter = { rx: number; tx: number; t: number } | null;

/** Cumulative CPU counters carried between ticks. Diffing these across two
 *  reads gives an accurate utilisation, unlike Docker's one-shot
 *  `precpu_stats` (which a `stream=false` read leaves unreliable and would
 *  render as a suspiciously flat line). */
export type CpuCounter = { total: number; system: number } | null;

export type CollectDeps = {
  /** Whether the live loader has the `tickMetrics` capability (Paper's
   *  `tps`/`mspt`). When false those fields stay null and we skip asking. */
  tpsSupported: boolean;
  run: CommandRunner;
  stats: () => Promise<ContainerResources>;
  ping: () => Promise<{
    playersOnline: number | null;
    playersMax: number | null;
    pingMs: number | null;
  }>;
  now: number;
  prevNet: NetCounter;
  prevCpu: CpuCounter;
};

// Derive a per-second byte rate from two cumulative counter reads. Returns
// null on the first read or after a counter reset (container restart makes
// `cur < prev`), so the chart shows a gap rather than a bogus spike.
function rate(cur: number | null, prev: number | null, dtMs: number): number | null {
  if (cur == null || prev == null || dtMs <= 0) return null;
  if (cur < prev) return null;
  return Math.round(((cur - prev) / dtMs) * 1000);
}

// Utilisation from the delta between two cumulative reads. Returns null on the
// first read or after a counter reset (container restart), so the chart shows
// a gap rather than a bogus value — same discipline as the network rate.
function cpuPercentFromDelta(
  res: ContainerResources | null,
  prev: CpuCounter,
): number | null {
  if (res?.cpuTotalUsage == null || res.systemCpuUsage == null || !prev) {
    return null;
  }
  const cpuDelta = res.cpuTotalUsage - prev.total;
  const sysDelta = res.systemCpuUsage - prev.system;
  if (cpuDelta <= 0 || sysDelta <= 0) return null;
  const cores = res.onlineCpus ?? 1;
  return Math.round((cpuDelta / sysDelta) * cores * 100 * 10) / 10;
}

/** Take one sample. Pure aside from the injected async reads; returns the
 *  sample plus the network + CPU counters to carry into the next tick. */
export async function collectSample(
  deps: CollectDeps,
): Promise<{ sample: MetricSample; net: NetCounter; cpu: CpuCounter }> {
  const { now, prevNet, prevCpu } = deps;

  // Tick health (loaders with tick metrics only). Each read independently guarded.
  let tps1: number | null = null;
  let tps5: number | null = null;
  let tps15: number | null = null;
  let msptAvg: number | null = null;
  let msptMin: number | null = null;
  let msptMax: number | null = null;
  if (deps.tpsSupported) {
    try {
      const tps = await readTps(deps.run);
      if (tps) ({ m1: tps1, m5: tps5, m15: tps15 } = tps);
    } catch {
      /* leave tps null */
    }
    try {
      const mspt = await readMspt(deps.run);
      if (mspt) ({ avg: msptAvg, min: msptMin, max: msptMax } = mspt);
    } catch {
      /* leave mspt null */
    }
  }

  // Container resources + network counters.
  let resources: ContainerResources | null = null;
  try {
    resources = await deps.stats();
  } catch {
    resources = null;
  }
  const dtMs = prevNet ? now - prevNet.t : 0;
  const netRxBytesPerSec = rate(
    resources?.networkRxBytes ?? null,
    prevNet?.rx ?? null,
    dtMs,
  );
  const netTxBytesPerSec = rate(
    resources?.networkTxBytes ?? null,
    prevNet?.tx ?? null,
    dtMs,
  );
  const net: NetCounter =
    resources?.networkRxBytes != null && resources?.networkTxBytes != null
      ? { rx: resources.networkRxBytes, tx: resources.networkTxBytes, t: now }
      : prevNet;

  // Accurate CPU from the consecutive-read delta; first tick (or post-reset)
  // is a gap, never the unreliable one-shot value.
  const cpuPercent = cpuPercentFromDelta(resources, prevCpu);
  const cpu: CpuCounter =
    resources?.cpuTotalUsage != null && resources?.systemCpuUsage != null
      ? { total: resources.cpuTotalUsage, system: resources.systemCpuUsage }
      : prevCpu;

  // Players + ping.
  let playersOnline: number | null = null;
  let playersMax: number | null = null;
  let pingMs: number | null = null;
  try {
    ({ playersOnline, playersMax, pingMs } = await deps.ping());
  } catch {
    /* leave ping null */
  }

  const sample: MetricSample = {
    t: now,
    tps1,
    tps5,
    tps15,
    msptAvg,
    msptMin,
    msptMax,
    cpuPercent,
    memUsedBytes: resources?.memoryUsageBytes ?? null,
    memLimitBytes: resources?.memoryLimitBytes ?? null,
    netRxBytesPerSec,
    netTxBytesPerSec,
    playersOnline,
    playersMax,
    pingMs,
    // Filled on the slower entity cadence by the sampler loop, not here.
    entitiesTotal: null,
  };
  return { sample, net, cpu };
}

/** Whether the every-Nth entity count should run this cycle. The count scans
 *  all entities per dimension on the main thread, so we skip it when the latest
 *  tick-health read shows the server already at/over the tick budget — piling a
 *  full scan onto a server that's failing to keep up only deepens the lag. No
 *  mspt signal (non-Paper loader → null) means proceed as before. */
export function entityScanShouldRun(msptAvg: number | null): boolean {
  return msptAvg == null || msptAvg < METRIC_ENTITY_SKIP_MSPT_MS;
}

export type MetricsSampler = { stop: () => void };

export type StartMetricsSamplerOptions = {
  db: DB;
  intervalMs?: number;
  now?: () => number;
  onError?: (err: unknown) => void;
};

// Prune every this-many ticks (≈ once a minute at the default cadence) rather
// than on every tick: the delete is cheap but pointless to run at 5s.
const PRUNE_EVERY_TICKS = 12;

export function startMetricsSampler(
  opts: StartMetricsSamplerOptions,
): MetricsSampler {
  const now = opts.now ?? (() => Date.now());
  const onError = opts.onError ?? defaultOnError;
  const intervalMs = resolveIntervalMs(opts.intervalMs);
  const containerName = process.env.MINECRAFT_CONTAINER ?? "minecraft";

  let stopped = false;
  let running = false; // overlap guard: skip a tick if the previous is slow
  let ticks = 0;
  let prevNet: NetCounter = null;
  let prevCpu: CpuCounter = null;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const paused = isSmartSleepActive();
      const loader = paused
        ? { tpsSupported: false, repliesSupported: false }
        : await safeLoader();
      const { run } = gameServer().console;
      const { sample, net, cpu } = await collectSample({
        tpsSupported: loader.tpsSupported,
        run,
        stats: () => createDockerClient().stats(containerName),
        ping: realPing,
        now: now(),
        prevNet,
        prevCpu,
      });
      prevNet = net;
      prevCpu = cpu;

      // Entity load is sampled on a slower cadence (each count scans every
      // entity through the console). On those ticks it fills the row's entitiesTotal and
      // refreshes the latest world-load snapshot; other ticks leave it null. The
      // scan runs on the server main thread, so it's also gated on tick health:
      // a server already over budget skips the cycle rather than being pushed
      // deeper (entityScanShouldRun) — that also means no scoreboard writes, so
      // there's nothing to silence on a skipped cycle.
      if (
        loader.repliesSupported &&
        ticks % METRIC_ENTITY_SAMPLE_EVERY === 0 &&
        entityScanShouldRun(sample.msptAvg)
      ) {
        try {
          // Re-assert every entity sample, not once per process. The gamerule
          // silencing and the objective both live in the world, and Beacon
          // recreates the Minecraft container (lifecycle ops, restarts) under a
          // long-lived admin-rpc — a once-per-boot latch would leave the new
          // world un-silenced, so `scoreboard players set` would echo `[Rcon: …]`
          // to every op every ~30s. Both commands are idempotent and silent, and
          // ensure runs before collect's writes, so even a just-recreated world
          // is quiet from its first sample. Costs two console round-trips/sample.
          await ensureEntityObjective(run);
          const snap = await collectEntityLoad(run, sample.t);
          if (snap) {
            sample.entitiesTotal = snap.entitiesTotal;
            if (!stopped) setWorldLoad(opts.db, snap);
          }
        } catch {
          // Server down or vanilla commands unavailable: leave the panel gated.
        }
      }

      if (stopped) return;
      insertSample(opts.db, sample);
      upsertCurrentRollup(opts.db, sample.t);
      if (ticks % PRUNE_EVERY_TICKS === 0) pruneMetrics(opts.db, sample.t);
      ticks += 1;
    } catch (err) {
      onError(err);
    } finally {
      running = false;
    }
  };

  // A short post-boot tick so the page has at least one point quickly.
  const bootTimer = setTimeout(() => void tick(), 2_000);
  const interval = setInterval(() => void tick(), intervalMs);
  bootTimer.unref?.();
  interval.unref?.();

  return {
    stop: () => {
      stopped = true;
      clearTimeout(bootTimer);
      clearInterval(interval);
    },
  };
}

async function safeLoader(): Promise<{ tpsSupported: boolean; repliesSupported: boolean }> {
  try {
    const loader = await getLiveLoader();
    return {
      tpsSupported: loaderSupports(loader, "tickMetrics"),
      // The entity scan reads scoreboard replies off the console.
      repliesSupported: loaderSupports(loader, "commandReplies"),
    };
  } catch {
    return { tpsSupported: false, repliesSupported: false };
  }
}

async function realPing(): Promise<{
  playersOnline: number | null;
  playersMax: number | null;
  pingMs: number | null;
}> {
  const status = await queryMinecraftStatus();
  return {
    playersOnline: status.players.online,
    playersMax: status.players.max,
    pingMs: status.latencyMs,
  };
}

function resolveIntervalMs(override?: number): number {
  if (override && override > 0) return override;
  const env = Number(process.env.METRICS_SAMPLE_INTERVAL_MS);
  if (Number.isFinite(env) && env >= 1000) return env;
  return METRIC_SAMPLE_INTERVAL_MS;
}

function defaultOnError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[metrics-sampler] tick failed: ${msg}`);
}

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  METRIC_WORLD_LOAD_STALE_MS,
  type MetricSample,
  type WorldLoadSnapshot,
} from "@beacon/shared/server-metrics";
import {
  aggregateSamples,
  bucketSeries,
  freshWorldLoad,
} from "./metrics-store.js";

function sample(t: number, over: Partial<MetricSample> = {}): MetricSample {
  return {
    t,
    tps1: null,
    tps5: null,
    tps15: null,
    msptAvg: null,
    msptMin: null,
    msptMax: null,
    cpuPercent: null,
    memUsedBytes: null,
    memLimitBytes: null,
    netRxBytesPerSec: null,
    netTxBytesPerSec: null,
    playersOnline: null,
    playersMax: null,
    pingMs: null,
    entitiesTotal: null,
    ...over,
  };
}

test("aggregateSamples averages entity counts across the measured points", () => {
  // Entities are sampled sparsely: most points are null, only some carry a
  // value. The aggregate must average the measured ones, not treat null as 0.
  const agg = aggregateSamples(
    [
      sample(0, { entitiesTotal: null }),
      sample(1, { entitiesTotal: 200 }),
      sample(2, { entitiesTotal: null }),
      sample(3, { entitiesTotal: 240 }),
    ],
    0,
  );
  assert.equal(agg.entitiesTotal, 220);
});

test("aggregateSamples averages headline values and keeps the worst case", () => {
  const agg = aggregateSamples(
    [
      sample(0, { msptAvg: 10, msptMin: 8, msptMax: 12, cpuPercent: 20, playersMax: 60, playersOnline: 4 }),
      sample(1, { msptAvg: 30, msptMin: 5, msptMax: 90, cpuPercent: 40, playersMax: 60, playersOnline: 8 }),
    ],
    100,
  );
  assert.equal(agg.t, 100);
  assert.equal(agg.msptAvg, 20); // mean
  assert.equal(agg.msptMin, 5); // min of mins
  assert.equal(agg.msptMax, 90); // max of maxes (the spike survives)
  assert.equal(agg.cpuPercent, 30);
  assert.equal(agg.playersOnline, 6); // rounded mean
  assert.equal(agg.playersMax, 60);
});

test("aggregateSamples ignores nulls and stays null when nothing read", () => {
  const agg = aggregateSamples(
    [sample(0, { cpuPercent: null }), sample(1, { cpuPercent: 50 })],
    0,
  );
  assert.equal(agg.cpuPercent, 50); // the one reading, not 25
  assert.equal(agg.tps1, null); // no readings at all → stays a gap
});

test("aggregateSamples carries the last memory limit, not an average", () => {
  const agg = aggregateSamples(
    [sample(0, { memLimitBytes: 8 }), sample(1, { memLimitBytes: 16 })],
    0,
  );
  assert.equal(agg.memLimitBytes, 16);
});

test("bucketSeries returns input untouched when already small", () => {
  const input = [sample(0), sample(1), sample(2)];
  assert.equal(bucketSeries(input, 0, 10, 10), input);
});

test("bucketSeries down-samples to roughly the target point count", () => {
  const input = Array.from({ length: 100 }, (_, i) =>
    sample(i * 10, { cpuPercent: i }),
  );
  const out = bucketSeries(input, 0, 1000, 10);
  assert.ok(out.length <= 10, `expected ≤10 points, got ${out.length}`);
  assert.ok(out.length >= 8);
  // Points stay ordered and span the window.
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i]!.t >= out[i - 1]!.t);
  }
});

function worldLoad(at: number): WorldLoadSnapshot {
  return {
    at,
    entitiesTotal: 100,
    itemsTotal: 20,
    byDimension: [{ dimension: "minecraft:overworld", entities: 100, items: 20 }],
    chunksLoaded: null,
  };
}

test("freshWorldLoad keeps a snapshot within the stale window", () => {
  const now = 1_000_000;
  const recent = worldLoad(now - 5_000);
  assert.equal(freshWorldLoad(recent, now), recent);
  // The window edge still counts as fresh.
  const edge = worldLoad(now - METRIC_WORLD_LOAD_STALE_MS);
  assert.equal(freshWorldLoad(edge, now), edge);
});

test("freshWorldLoad drops a snapshot past the stale window", () => {
  const now = 1_000_000;
  const stale = worldLoad(now - METRIC_WORLD_LOAD_STALE_MS - 1);
  assert.equal(freshWorldLoad(stale, now), null);
});

test("freshWorldLoad passes through a missing snapshot", () => {
  assert.equal(freshWorldLoad(null, 1_000_000), null);
});

test("bucketSeries drops empty slots rather than inventing points", () => {
  // Two clusters with a wide gap: no fabricated points fill the gap.
  const input = [
    sample(0, { cpuPercent: 10 }),
    sample(10, { cpuPercent: 12 }),
    sample(990, { cpuPercent: 80 }),
    sample(1000, { cpuPercent: 82 }),
  ];
  const out = bucketSeries(input, 0, 1000, 100);
  assert.ok(out.length <= 4);
  assert.ok(out.every((p) => p.cpuPercent != null));
});

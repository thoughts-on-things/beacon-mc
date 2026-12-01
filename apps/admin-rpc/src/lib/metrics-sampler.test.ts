import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContainerResources } from "@beacon/shared/server-performance";
import {
  collectSample,
  entityScanShouldRun,
  type CollectDeps,
} from "./metrics-sampler.js";

const RESOURCES: ContainerResources = {
  memoryUsageBytes: 4_000,
  memoryLimitBytes: 8_000,
  cpuPercent: 33,
  cpuTotalUsage: 1_000_000_000,
  systemCpuUsage: 4_000_000_000,
  onlineCpus: 2,
  networkRxBytes: 10_000,
  networkTxBytes: 20_000,
};

function deps(over: Partial<CollectDeps> = {}): CollectDeps {
  return {
    tpsSupported: true,
    exec: async (cmd) =>
      cmd === "tps"
        ? "TPS from last 1m, 5m, 15m: 20.0, 19.9, 19.8"
        : "Server tick times (avg/min/max) from last 5s: 8.0/3.0/30.0",
    stats: async () => RESOURCES,
    ping: async () => ({ playersOnline: 5, playersMax: 60, pingMs: 42 }),
    now: 1_000,
    prevNet: null,
    prevCpu: null,
    ...over,
  };
}

test("collectSample maps every source into one point", async () => {
  const { sample } = await collectSample(deps());
  assert.equal(sample.tps1, 20.0);
  assert.equal(sample.tps15, 19.8);
  assert.equal(sample.msptAvg, 8.0);
  assert.equal(sample.msptMax, 30.0);
  assert.equal(sample.memUsedBytes, 4_000);
  assert.equal(sample.playersOnline, 5);
  assert.equal(sample.pingMs, 42);
});

test("collectSample leaves CPU null on the first read but carries the counter", async () => {
  const { sample, cpu } = await collectSample(deps());
  assert.equal(sample.cpuPercent, null);
  assert.deepEqual(cpu, { total: 1_000_000_000, system: 4_000_000_000 });
});

test("collectSample derives CPU% from the counter delta", async () => {
  const { sample } = await collectSample(
    deps({
      prevCpu: { total: 1_000_000_000, system: 4_000_000_000 },
      stats: async () => ({
        ...RESOURCES,
        cpuTotalUsage: 2_000_000_000, // +1e9
        systemCpuUsage: 8_000_000_000, // +4e9 → 25% of system, ×2 cores = 50%
        onlineCpus: 2,
      }),
    }),
  );
  assert.equal(sample.cpuPercent, 50);
});

test("collectSample treats a CPU counter reset as a gap", async () => {
  const { sample } = await collectSample(
    deps({
      prevCpu: { total: 9_000_000_000, system: 20_000_000_000 },
      stats: async () => ({ ...RESOURCES, cpuTotalUsage: 5, systemCpuUsage: 9 }),
    }),
  );
  assert.equal(sample.cpuPercent, null);
});

test("collectSample leaves the first network rate null (no prior counter)", async () => {
  const { sample, net } = await collectSample(deps());
  assert.equal(sample.netRxBytesPerSec, null);
  assert.equal(sample.netTxBytesPerSec, null);
  assert.deepEqual(net, { rx: 10_000, tx: 20_000, t: 1_000 });
});

test("collectSample derives a per-second rate from the counter delta", async () => {
  const { sample } = await collectSample(
    deps({
      now: 6_000, // +5s
      prevNet: { rx: 10_000, tx: 20_000, t: 1_000 },
      stats: async () => ({
        ...RESOURCES,
        networkRxBytes: 15_000, // +5000 bytes over 5s = 1000 B/s
        networkTxBytes: 40_000, // +20000 over 5s = 4000 B/s
      }),
    }),
  );
  assert.equal(sample.netRxBytesPerSec, 1_000);
  assert.equal(sample.netTxBytesPerSec, 4_000);
});

test("collectSample treats a counter reset as a gap, not a spike", async () => {
  const { sample } = await collectSample(
    deps({
      now: 6_000,
      prevNet: { rx: 1_000_000, tx: 2_000_000, t: 1_000 },
      stats: async () => ({
        ...RESOURCES,
        networkRxBytes: 500, // counter reset (container restart)
        networkTxBytes: 800,
      }),
    }),
  );
  assert.equal(sample.netRxBytesPerSec, null);
  assert.equal(sample.netTxBytesPerSec, null);
});

test("collectSample skips RCON when the loader has no tps support", async () => {
  let execCalls = 0;
  const { sample } = await collectSample(
    deps({
      tpsSupported: false,
      exec: async () => {
        execCalls += 1;
        return "";
      },
    }),
  );
  assert.equal(execCalls, 0);
  assert.equal(sample.tps1, null);
  assert.equal(sample.msptAvg, null);
  // Docker + ping still recorded.
  assert.equal(sample.memUsedBytes, 4_000);
  assert.equal(sample.playersOnline, 5);
});

test("entityScanShouldRun runs while tick health is comfortable or unknown", () => {
  assert.equal(entityScanShouldRun(null), true); // non-Paper loader: no signal
  assert.equal(entityScanShouldRun(8), true); // healthy
  assert.equal(entityScanShouldRun(49.9), true); // busy but under the 50ms budget
});

test("entityScanShouldRun skips the scan once the server is at/over the tick budget", () => {
  assert.equal(entityScanShouldRun(50), false); // at the 50ms budget
  assert.equal(entityScanShouldRun(120), false); // badly behind
});

test("collectSample survives a failing source without throwing", async () => {
  const { sample } = await collectSample(
    deps({
      stats: async () => {
        throw new Error("docker down");
      },
    }),
  );
  assert.equal(sample.cpuPercent, null);
  assert.equal(sample.memUsedBytes, null);
  // RCON + ping still landed.
  assert.equal(sample.tps1, 20.0);
  assert.equal(sample.playersOnline, 5);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContainerResources } from "@beacon/shared/server-performance";
import {
  buildMemoryBudget,
  buildOptimizationTips,
  getServerPerformance,
  parseMemoryEnv,
  parseMspt,
  type PerformanceDeps,
} from "./server-performance.js";

const MSPT_REPLY =
  "§6Server tick times §7(§eavg§7/§emin§7/§emax§7)§8 from last 5s§7,§8 10s§7,§8 1m§7:\n" +
  "§7◴ §a4.32§7/§a3.10§7/§a8.40§7,§8 §a4.50§7/§a3.20§7/§a9.10§7,§8 §a4.60§7/§a3.30§7/§a12.0";

test("parseMspt takes the first avg/min/max triple, ignoring the header", () => {
  assert.deepEqual(parseMspt(MSPT_REPLY), { avg: 4.32, min: 3.1, max: 8.4 });
});

test("parseMspt parses a plain unformatted reply", () => {
  assert.deepEqual(parseMspt("avg/min/max: 51.0/12.0/180.0"), {
    avg: 51,
    min: 12,
    max: 180,
  });
});

test("parseMspt returns null for an older Paper without the command", () => {
  assert.equal(parseMspt("Unknown or incomplete command"), null);
});

test("parseMemoryEnv handles JVM-style size suffixes", () => {
  assert.equal(parseMemoryEnv("2G"), 2 * 2 ** 30);
  assert.equal(parseMemoryEnv("4096M"), 4096 * 2 ** 20);
  assert.equal(parseMemoryEnv("2048"), 2048 * 2 ** 20);
  assert.equal(parseMemoryEnv("1g"), 2 ** 30);
});

test("parseMemoryEnv rejects malformed values", () => {
  assert.equal(parseMemoryEnv(undefined), null);
  assert.equal(parseMemoryEnv(""), null);
  assert.equal(parseMemoryEnv("lots"), null);
  assert.equal(parseMemoryEnv("0G"), null);
});

const HEALTHY_RESOURCES: ContainerResources = {
  memoryUsageBytes: 4 * 2 ** 30,
  memoryLimitBytes: 12 * 2 ** 30,
  cpuPercent: 40,
  cpuTotalUsage: null,
  systemCpuUsage: null,
  onlineCpus: null,
  networkRxBytes: null,
  networkTxBytes: null,
};

test("buildOptimizationTips flags nothing on a healthy server", () => {
  const tips = buildOptimizationTips({
    containerEnv: {
      VIEW_DISTANCE: "10",
      SIMULATION_DISTANCE: "6",
      MAX_PLAYERS: "20",
      MEMORY: "12G",
    },
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    resources: HEALTHY_RESOURCES,
  });
  assert.deepEqual(tips, []);
});

test("buildOptimizationTips suggests trimming a high simulation distance", () => {
  const tips = buildOptimizationTips({
    containerEnv: { SIMULATION_DISTANCE: "12" },
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    resources: HEALTHY_RESOURCES,
  });
  assert.equal(tips.length, 1);
  assert.equal(tips[0]!.id, "sim-distance");
  assert.equal(tips[0]!.severity, "suggestion");
});

test("buildOptimizationTips suggests trimming a high view distance", () => {
  const tips = buildOptimizationTips({
    containerEnv: { VIEW_DISTANCE: "20" },
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    resources: HEALTHY_RESOURCES,
  });
  assert.equal(tips.length, 1);
  assert.equal(tips[0]!.id, "view-distance");
});

test("buildOptimizationTips warns on memory pressure", () => {
  const tips = buildOptimizationTips({
    containerEnv: {},
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    resources: {
      memoryUsageBytes: 11.5 * 2 ** 30,
      memoryLimitBytes: 12 * 2 ** 30,
      cpuPercent: 70,
      cpuTotalUsage: null,
      systemCpuUsage: null,
      onlineCpus: null,
      networkRxBytes: null,
      networkTxBytes: null,
    },
  });
  assert.equal(tips.length, 1);
  assert.equal(tips[0]!.id, "memory-pressure");
  assert.equal(tips[0]!.severity, "warning");
});

test("buildOptimizationTips escalates distance tips to critical-tier ordering under severe lag", () => {
  const tips = buildOptimizationTips({
    containerEnv: { VIEW_DISTANCE: "16", SIMULATION_DISTANCE: "12" },
    tps: { m1: 14, m5: 16, m15: 18 },
    mspt: { avg: 72, min: 40, max: 210 },
    resources: HEALTHY_RESOURCES,
  });
  // Critical tick tip comes first; distance tips escalate to "warning".
  assert.equal(tips[0]!.id, "tick-severe");
  assert.equal(tips[0]!.severity, "critical");
  const sim = tips.find((t) => t.id === "sim-distance");
  assert.equal(sim?.severity, "warning");
});

test("buildOptimizationTips flags a thin heap for the player cap", () => {
  const tips = buildOptimizationTips({
    containerEnv: { MEMORY: "2G", MAX_PLAYERS: "20" },
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    resources: HEALTHY_RESOURCES,
  });
  assert.ok(tips.some((t) => t.id === "memory-per-player"));
});

test("buildOptimizationTips flags tick spikes when the average is healthy", () => {
  const tips = buildOptimizationTips({
    containerEnv: {},
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 6, min: 3, max: 320 },
    resources: HEALTHY_RESOURCES,
  });
  const stall = tips.find((t) => t.id === "tick-stall");
  assert.equal(stall?.severity, "warning");
  assert.match(stall!.title, /320ms/);
});

test("buildOptimizationTips does not double-report a spike under sustained lag", () => {
  const tips = buildOptimizationTips({
    containerEnv: {},
    tps: { m1: 14, m5: 16, m15: 18 },
    mspt: { avg: 70, min: 40, max: 320 },
    resources: HEALTHY_RESOURCES,
  });
  assert.equal(
    tips.find((t) => t.id === "tick-stall"),
    undefined,
  );
  assert.ok(tips.some((t) => t.id === "tick-severe"));
});

test("buildOptimizationTips flags CPU near host capacity (cores-aware)", () => {
  const tips = buildOptimizationTips({
    containerEnv: {},
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    resources: { ...HEALTHY_RESOURCES, cpuPercent: 370, onlineCpus: 4 },
  });
  const cpu = tips.find((t) => t.id === "cpu-saturation");
  assert.ok(cpu, "expected a cpu-saturation tip");
  assert.match(cpu!.title, /3\.7 of 4 cores/);
});

test("buildOptimizationTips does not flag the same load on a host with cores to spare", () => {
  const tips = buildOptimizationTips({
    containerEnv: {},
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    // 370% across 16 cores is ~23% of the host — healthy, not saturated.
    resources: { ...HEALTHY_RESOURCES, cpuPercent: 370, onlineCpus: 16 },
  });
  assert.equal(
    tips.find((t) => t.id === "cpu-saturation"),
    undefined,
  );
});

test("buildOptimizationTips flags an oversized heap for a small player cap", () => {
  const tips = buildOptimizationTips({
    containerEnv: { MEMORY: "12G", MAX_PLAYERS: "6" },
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    resources: HEALTHY_RESOURCES,
  });
  assert.ok(tips.some((t) => t.id === "heap-oversized"));
});

test("buildOptimizationTips does not call a large heap oversized when the cap justifies it", () => {
  const tips = buildOptimizationTips({
    containerEnv: { MEMORY: "12G", MAX_PLAYERS: "20" },
    tps: { m1: 20, m5: 20, m15: 20 },
    mspt: { avg: 8, min: 3, max: 30 },
    resources: HEALTHY_RESOURCES,
  });
  assert.equal(
    tips.find((t) => t.id === "heap-oversized"),
    undefined,
  );
});

test("buildMemoryBudget splits Minecraft heap from Docker container cap", () => {
  const budget = buildMemoryBudget(
    { MEMORY: "12G" },
    {
      ...HEALTHY_RESOURCES,
      memoryLimitBytes: 18 * 2 ** 30,
      memoryUsageBytes: 13 * 2 ** 30,
    },
  );

  assert.equal(budget.minecraftHeapBytes, 12 * 2 ** 30);
  assert.equal(budget.minecraftHeapSource, "MEMORY");
  assert.equal(budget.minecraftHeapValue, "12G");
  assert.equal(budget.containerLimitBytes, 18 * 2 ** 30);
  assert.equal(budget.expectedContainerLimitBytes, 18 * 2 ** 30);
  assert.equal(budget.containerUsageBytes, 13 * 2 ** 30);
  assert.equal(budget.headroomBytes, 6 * 2 ** 30);
});

test("buildMemoryBudget uses the largest declared heap override", () => {
  const budget = buildMemoryBudget(
    { MEMORY: "8G", MAX_MEMORY: "12G" },
    {
      ...HEALTHY_RESOURCES,
      memoryLimitBytes: 18 * 2 ** 30,
    },
  );

  assert.equal(budget.minecraftHeapBytes, 12 * 2 ** 30);
  assert.equal(budget.minecraftHeapSource, "MAX_MEMORY");
  assert.equal(budget.expectedContainerLimitBytes, 18 * 2 ** 30);
  assert.equal(budget.headroomBytes, 6 * 2 ** 30);
});

function makeDeps(overrides: Partial<PerformanceDeps> = {}): PerformanceDeps {
  return {
    exec: async (cmd) =>
      cmd === "tps"
        ? "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0"
        : MSPT_REPLY,
    containerName: "minecraft",
    inspect: async () => ({
      startedAt: new Date(Date.now() - 3_600_000).toISOString(),
      health: "healthy",
      env: { SIMULATION_DISTANCE: "6" },
    }),
    stats: async () => HEALTHY_RESOURCES,
    pingMinecraft: async () => true,
    ...overrides,
  };
}

test("getServerPerformance assembles a full healthy sample", async () => {
  const perf = await getServerPerformance(makeDeps({
    inspect: async () => ({
      startedAt: new Date(Date.now() - 3_600_000).toISOString(),
      health: "healthy",
      env: { MEMORY: "12G", SIMULATION_DISTANCE: "6" },
    }),
    stats: async () => ({ ...HEALTHY_RESOURCES, memoryLimitBytes: 18 * 2 ** 30 }),
  }));
  assert.equal(perf.rconAvailable, true);
  assert.equal(perf.dockerAvailable, true);
  assert.equal(perf.minecraftReachable, true);
  assert.deepEqual(perf.tps, { m1: 20, m5: 20, m15: 20 });
  assert.deepEqual(perf.mspt, { avg: 4.32, min: 3.1, max: 8.4 });
  assert.ok(perf.uptimeSeconds! >= 3590);
  assert.equal(perf.containerHealth, "healthy");
  assert.equal(perf.memoryBudget.minecraftHeapBytes, 12 * 2 ** 30);
  assert.equal(perf.memoryBudget.containerLimitBytes, 18 * 2 ** 30);
  assert.equal(perf.memoryBudget.headroomBytes, 6 * 2 ** 30);
  assert.deepEqual(perf.tips, []);
  assert.equal(perf.error, null);
});

test("getServerPerformance degrades cleanly when RCON is down", async () => {
  const perf = await getServerPerformance(
    makeDeps({
      exec: async () => {
        throw new Error("Minecraft server unreachable: ECONNREFUSED");
      },
    }),
  );
  assert.equal(perf.rconAvailable, false);
  assert.equal(perf.tps, null);
  assert.equal(perf.mspt, null);
  // Docker-side metrics still resolve.
  assert.equal(perf.dockerAvailable, true);
});

test("getServerPerformance degrades cleanly when Docker is down", async () => {
  const perf = await getServerPerformance(
    makeDeps({
      inspect: async () => {
        throw new Error("docker socket not found");
      },
      stats: async () => {
        throw new Error("docker socket not found");
      },
    }),
  );
  assert.equal(perf.dockerAvailable, false);
  assert.equal(perf.resources.memoryUsageBytes, null);
  assert.equal(perf.memoryBudget.minecraftHeapBytes, null);
  assert.equal(perf.uptimeSeconds, null);
  assert.equal(perf.containerHealth, null);
  // RCON-side metrics still resolve.
  assert.equal(perf.rconAvailable, true);
});

import assert from "node:assert/strict";
import test from "node:test";
import { verbs } from "./verbs.js";

test("system.performance preserves the smart-sleep state", () => {
  const result = verbs["system.performance"].output.parse({
    checkedAt: new Date(0).toISOString(),
    consoleAvailable: false,
    dockerAvailable: true,
    minecraftReachable: true,
    sleeping: true,
    tps: null,
    mspt: null,
    resources: {
      memoryUsageBytes: null,
      memoryLimitBytes: null,
      cpuPercent: null,
      cpuTotalUsage: null,
      systemCpuUsage: null,
      onlineCpus: null,
      networkRxBytes: null,
      networkTxBytes: null,
    },
    memoryBudget: {
      minecraftHeapBytes: null,
      minecraftHeapSource: null,
      minecraftHeapValue: null,
      containerLimitBytes: null,
      expectedContainerLimitBytes: null,
      containerUsageBytes: null,
      headroomBytes: null,
    },
    uptimeSeconds: 60,
    containerHealth: "healthy",
    tips: [],
    error: null,
  });
  assert.equal(result.sleeping, true);
});

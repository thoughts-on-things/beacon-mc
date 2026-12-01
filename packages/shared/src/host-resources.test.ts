import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_MIN_FREE_DISK_MIB,
  DEFAULT_MIN_FREE_MEM_MIB,
  evaluateResourceGate,
  parseMemAvailableMiB,
  resourceFloorsFromEnv,
} from "./host-resources.js";

describe("parseMemAvailableMiB", () => {
  it("reads MemAvailable in kB", () => {
    const meminfo = [
      "MemTotal:        8044388 kB",
      "MemFree:          512000 kB",
      "MemAvailable:    2097152 kB",
      "Buffers:           80064 kB",
    ].join("\n");
    assert.equal(parseMemAvailableMiB(meminfo), 2048);
  });

  it("returns null when the field is absent (old kernels, non-Linux)", () => {
    assert.equal(parseMemAvailableMiB("MemTotal: 1 kB\nMemFree: 1 kB"), null);
  });

  it("does not match MemAvailable as a substring of another field", () => {
    assert.equal(parseMemAvailableMiB("NotMemAvailable: 12345 kB"), null);
  });
});

describe("resourceFloorsFromEnv", () => {
  it("defaults when unset or garbage", () => {
    assert.deepEqual(resourceFloorsFromEnv({}), {
      minFreeMemMiB: DEFAULT_MIN_FREE_MEM_MIB,
      minFreeDiskMiB: DEFAULT_MIN_FREE_DISK_MIB,
    });
    assert.deepEqual(
      resourceFloorsFromEnv({
        BEACON_UPGRADE_MIN_FREE_MEM_MIB: "lots",
        BEACON_UPGRADE_MIN_FREE_DISK_MIB: "-5",
      }),
      {
        minFreeMemMiB: DEFAULT_MIN_FREE_MEM_MIB,
        minFreeDiskMiB: DEFAULT_MIN_FREE_DISK_MIB,
      },
    );
  });

  it("honors overrides, including 0 to disable", () => {
    assert.deepEqual(
      resourceFloorsFromEnv({
        BEACON_UPGRADE_MIN_FREE_MEM_MIB: "256",
        BEACON_UPGRADE_MIN_FREE_DISK_MIB: "0",
      }),
      { minFreeMemMiB: 256, minFreeDiskMiB: 0 },
    );
  });
});

describe("evaluateResourceGate", () => {
  const floors = { minFreeMemMiB: 1024, minFreeDiskMiB: 4096 };

  it("passes when both readings clear their floors", () => {
    const gate = evaluateResourceGate(
      { memAvailableMiB: 2048, diskFreeMiB: 9000 },
      floors,
    );
    assert.equal(gate.ok, true);
    assert.deepEqual(gate.failures, []);
  });

  it("fails each floor independently with an actionable reason", () => {
    const gate = evaluateResourceGate(
      { memAvailableMiB: 300, diskFreeMiB: 100 },
      floors,
    );
    assert.equal(gate.ok, false);
    assert.equal(gate.failures.length, 2);
    assert.match(gate.failures[0]!, /300 MiB of memory/);
    assert.match(gate.failures[0]!, /BEACON_UPGRADE_MIN_FREE_MEM_MIB/);
    assert.match(gate.failures[1]!, /100 MiB of disk/);
  });

  it("passes unreadable (null) measurements — never block on missing data", () => {
    const gate = evaluateResourceGate(
      { memAvailableMiB: null, diskFreeMiB: null },
      floors,
    );
    assert.equal(gate.ok, true);
  });

  it("a 0 floor disables that gate", () => {
    const gate = evaluateResourceGate(
      { memAvailableMiB: 1, diskFreeMiB: 1 },
      { minFreeMemMiB: 0, minFreeDiskMiB: 0 },
    );
    assert.equal(gate.ok, true);
  });
});

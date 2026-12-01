import test from "node:test";
import assert from "node:assert/strict";
import {
  adminRpcMemoryLimit,
  beaconFootprintMiB,
  formatMiB,
  minecraftHeapForLimit,
  minecraftMemoryLimit,
  parseMemToMiB,
} from "./memory.js";

test("parseMemToMiB handles common JVM/Docker units", () => {
  assert.equal(parseMemToMiB("4G"), 4096);
  assert.equal(parseMemToMiB("4g"), 4096);
  assert.equal(parseMemToMiB("4096M"), 4096);
  assert.equal(parseMemToMiB("512m"), 512);
  assert.equal(parseMemToMiB("1k"), 1 / 1024);
  assert.equal(parseMemToMiB("2gb"), 2048);
  assert.equal(parseMemToMiB(" 1G "), 1024);
});

test("parseMemToMiB treats a bare number as bytes", () => {
  assert.equal(parseMemToMiB("1073741824"), 1024); // 1 GiB in bytes
});

test("parseMemToMiB returns null on garbage", () => {
  assert.equal(parseMemToMiB(""), null);
  assert.equal(parseMemToMiB("lots"), null);
  assert.equal(parseMemToMiB("4 gigs"), null);
  assert.equal(parseMemToMiB("-4G"), null);
  assert.equal(parseMemToMiB("0"), null);
});

test("formatMiB emits a unit both mem_limit and -Xmx accept", () => {
  assert.equal(formatMiB(2048), "2048m");
  assert.equal(formatMiB(2048.1), "2049m"); // ceil
  assert.equal(formatMiB(0), "1m"); // never zero
});

test("minecraftMemoryLimit clears heap + off-heap headroom", () => {
  // Small heap: floored at heap + 2G.
  assert.equal(minecraftMemoryLimit("4G"), "6144m");
  assert.equal(minecraftMemoryLimit("2G"), "4096m");
  // Large heap: headroom scales to heap/2.
  assert.equal(minecraftMemoryLimit("12G"), "18432m");
});

test("minecraftMemoryLimit falls back when MC_MEMORY is garbage", () => {
  assert.equal(minecraftMemoryLimit("nonsense"), "6144m"); // 4G default + 2G
});

test("minecraftHeapForLimit includes INIT_MEMORY and MAX_MEMORY overrides", () => {
  assert.equal(minecraftHeapForLimit(new Map([["MEMORY", "8G"]])), "8192m");
  assert.equal(
    minecraftHeapForLimit(
      new Map([
        ["MEMORY", "8G"],
        ["MAX_MEMORY", "12G"],
      ]),
    ),
    "12288m",
  );
  assert.equal(
    minecraftHeapForLimit(
      new Map([
        ["MEMORY", "8G"],
        ["INIT_MEMORY", "10G"],
        ["MAX_MEMORY", "6G"],
      ]),
    ),
    "10240m",
  );
});

test("adminRpcMemoryLimit covers render heap + Node + JVM overhead", () => {
  assert.equal(adminRpcMemoryLimit("1G"), "2048m");
  assert.equal(adminRpcMemoryLimit("2G"), "3072m");
  assert.equal(adminRpcMemoryLimit("garbage"), "2048m"); // 1G default + 1G
});

test("beaconFootprintMiB sums the stack with sane defaults", () => {
  // Defaults: mc 6144 + admin 2048 + web 512 + ingress 256 = 8960.
  const footprint = beaconFootprintMiB(new Map([["MC_MEMORY", "4G"]]));
  assert.equal(footprint, 8960);
});

test("beaconFootprintMiB scales with configured heaps", () => {
  const env = new Map([
    ["MC_MEMORY", "12G"],
    ["MAP_RENDER_MEMORY", "2G"],
    ["WEB_MEMORY_LIMIT", "512m"],
  ]);
  // mc 18432 + admin 3072 + web 512 + ingress 256 = 22272.
  assert.equal(beaconFootprintMiB(env), 22272);
});

test("beaconFootprintMiB uses defaults when env is empty", () => {
  // mc(4G default) 6144 + admin 2048 + web 512 + ingress 256 = 8960.
  assert.equal(beaconFootprintMiB(new Map()), 8960);
});

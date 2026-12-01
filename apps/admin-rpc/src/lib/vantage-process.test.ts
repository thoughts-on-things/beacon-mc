import assert from "node:assert/strict";
import { test } from "node:test";

import {
  classifyVantageLogLine,
  describeCrash,
  parseVantageProgressLine,
  vantageRenderArgs,
} from "./vantage-process.js";

test("vantageRenderArgs builds the render invocation", () => {
  assert.deepEqual(
    vantageRenderArgs({
      saveDir: "/mc-data/world",
      assetsDir: "/var/lib/beacon/vantage-assets/26.1.2/assets/minecraft",
      outDir: "/map-output/vantage/world",
      renderThreadCount: 2,
      memoryMiB: 512,
      tileChunks: 8,
      radiusChunks: 0,
      lightQuality: "smooth",
      biomeBlend: true,
      caveY: 55,
      gzipLevel: 9,
    }),
    [
      "render",
      "/mc-data/world",
      "--assets",
      "/var/lib/beacon/vantage-assets/26.1.2/assets/minecraft",
      "--out",
      "/map-output/vantage/world",
      "--threads",
      "2",
      "--memory",
      "512",
      "--tile-chunks",
      "8",
      "--light",
      "smooth",
      "--biome-blend",
      "on",
      "--caves",
      "55",
      "--gz",
      "9",
    ],
  );
});

test("vantageRenderArgs supports full caves and a bounded radius", () => {
  const args = vantageRenderArgs({
    saveDir: "/mc-data/world",
    assetsDir: "/assets/minecraft",
    outDir: "/out",
    renderThreadCount: 1,
    tileChunks: 16,
    radiusChunks: 256,
    lightQuality: "flat",
    biomeBlend: false,
    caveY: null,
    gzipLevel: 12,
  });
  assert.deepEqual(args.slice(-2), ["--radius", "256"]);
  assert.deepEqual(args.slice(args.indexOf("--caves"), args.indexOf("--caves") + 2), ["--caves", "full"]);
});

test("classifyVantageLogLine maps known failures to states", () => {
  const noRegions = classifyVantageLogLine(
    "no Minecraft region files found under:",
  );
  assert.equal(noRegions?.state, "world-load-failed");

  const noAssets = classifyVantageLogLine("no extracted assets found. Get them from a client jar first:");
  assert.equal(noAssets?.state, "missing-resources");

  assert.equal(classifyVantageLogLine("rendering tiles [8/81]"), null);
  assert.equal(classifyVantageLogLine(""), null);
});

test("classifyVantageLogLine maps crashes to actionable messages", () => {
  const oom = classifyVantageLogLine("error: OutOfMemory");
  assert.equal(oom?.state, "crashed");
  assert.match(oom!.message, /ran out of memory/i);
  assert.match(oom!.message, /thread count/i);

  const panic = classifyVantageLogLine(
    "thread 1234 panic: index out of bounds",
  );
  assert.equal(panic?.state, "crashed");
  assert.match(panic!.message, /panic: index out of bounds/);
});

test("parseVantageProgressLine parses `rendering tiles [n/m]`", () => {
  assert.deepEqual(parseVantageProgressLine("rendering tiles [8/81]"), {
    task: "Rendering tiles (8/81)",
    percent: (8 / 81) * 100,
    eta: null,
  });
  assert.deepEqual(parseVantageProgressLine("rendering tiles [81/81]"), {
    task: "Rendering tiles (81/81)",
    percent: 100,
    eta: null,
  });
  assert.equal(parseVantageProgressLine("rendering tiles [0/0]"), null);
  assert.equal(parseVantageProgressLine("tiles:   56 written"), null);
  assert.equal(parseVantageProgressLine(""), null);
});

test("describeCrash reports signal, OOM hint, and last output", () => {
  const killed = describeCrash(null, "SIGKILL", ["rendering tiles [40/81]"]);
  assert.match(killed, /killed by SIGKILL/);
  assert.match(killed, /out-of-memory/i);
  assert.match(killed, /rendering tiles \[40\/81\]/);

  // Docker never reports the reaping signal for a PID-1 child; a bare
  // null/null exit must still hint at the OOM killer.
  const codeless = describeCrash(null, null, []);
  assert.match(codeless, /exited without a code/);
  assert.match(codeless, /out-of-memory/i);

  const plain = describeCrash(3, null, ["boom"]);
  assert.match(plain, /exited with code 3/);
  assert.doesNotMatch(plain, /out-of-memory/i);
  assert.match(plain, /boom/);
});

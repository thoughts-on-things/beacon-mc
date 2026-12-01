import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  capabilitiesFromHelp,
  capabilitiesFromVersion,
  describeSidecarExit,
  isLikelyMemoryExit,
  probeVantageCapabilities,
  resolveVantageCapabilities,
  supportsLiveServer,
  vantageServerArgs,
  vantageServerBakeSlots,
} from "./vantage-server-process.js";

test("vantageServerArgs builds the sidecar invocation", () => {
  assert.deepEqual(
    vantageServerArgs({
      saveDir: "/mc-data/world",
      assetsDir: "/var/lib/beacon/vantage-assets/26.1.2/assets/minecraft",
      cacheDir: "/var/lib/beacon/vantage-server-cache/world",
      port: 8268,
      scanIntervalSeconds: 5,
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
      "server",
      "/mc-data/world",
      "--assets",
      "/var/lib/beacon/vantage-assets/26.1.2/assets/minecraft",
      "--out",
      "/var/lib/beacon/vantage-server-cache/world",
      "--host",
      "0.0.0.0",
      "--port",
      "8268",
      "--token-env",
      "VANTAGE_SERVER_TOKEN",
      "--scan-interval",
      "5",
      // renderThreadCount + 1: prebake takes all but one bake slot, so the
      // extra one is what keeps a viewer's fetch off the background queue.
      "--threads",
      "3",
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

test("vantageServerArgs supports full caves and a bounded radius", () => {
  const args = vantageServerArgs({
    saveDir: "/mc-data/world",
    assetsDir: "/assets/minecraft",
    cacheDir: "/cache/world",
    port: 9000,
    scanIntervalSeconds: 30,
    renderThreadCount: 1,
    memoryMiB: 256,
    tileChunks: 4,
    radiusChunks: 512,
    lightQuality: "flat",
    biomeBlend: false,
    caveY: null,
    gzipLevel: 1,
  });
  assert.ok(args.includes("full"));
  assert.equal(args[args.indexOf("--caves") + 1], "full");
  assert.equal(args[args.indexOf("--radius") + 1], "512");
  assert.equal(args[args.indexOf("--biome-blend") + 1], "off");
  // The quietest setting still leaves an interactive bake slot.
  assert.equal(args[args.indexOf("--threads") + 1], "2");
  // No focus file configured (older Vantage): the flag must not appear at
  // all — the sidecar rejects flags it doesn't know.
  assert.ok(!args.includes("--focus-file"));
});

test("vantageServerArgs points prebake at the focus file when one is given", () => {
  const args = vantageServerArgs({
    saveDir: "/mc-data/world",
    assetsDir: "/assets/minecraft",
    cacheDir: "/cache/world",
    focusFile: "/cache/world.focus.json",
    port: 8268,
    scanIntervalSeconds: 5,
    renderThreadCount: 1,
    memoryMiB: 512,
    tileChunks: 8,
    radiusChunks: 0,
    lightQuality: "smooth",
    biomeBlend: true,
    caveY: 55,
    gzipLevel: 9,
  });
  assert.equal(args[args.indexOf("--focus-file") + 1], "/cache/world.focus.json");
});

const nether = {
  saveDir: "/mc-data/world",
  assetsDir: "/assets/minecraft",
  cacheDir: "/cache/world/the_nether",
  port: 8269,
  scanIntervalSeconds: 5,
  renderThreadCount: 1,
  memoryMiB: 512,
  tileChunks: 8,
  radiusChunks: 0,
  lightQuality: "smooth" as const,
  biomeBlend: true,
  caveY: 55,
  gzipLevel: 9,
};

test("vantageServerArgs streams one dimension per session", () => {
  const args = vantageServerArgs({
    ...nether,
    dimension: "nether",
    ceiling: 104,
    prebake: false,
    lod: false,
  });
  assert.equal(args[args.indexOf("--dimension") + 1], "nether");
  assert.equal(args[args.indexOf("--ceiling") + 1], "104");
  // The dimensions nobody is watching bake on demand only.
  assert.equal(args[args.indexOf("--prebake") + 1], "off");
  // Vantage 0.14's authenticated server rejects the low-res files its live
  // manifest advertises, so Beacon keeps that unusable work disabled.
  assert.equal(args[args.indexOf("--lod") + 1], "off");
  assert.equal(
    args[args.indexOf("--threads") + 1],
    "1",
    "an on-demand-only sidecar needs no extra background slot",
  );
});

// The regression this guards: `--prebake` shipped in 0.10.0 and `--lod` in
// 0.13.0. A sidecar in between takes the first and exits on the second, so
// the two flags must never travel together by construction.
test("vantageServerArgs takes --prebake without --lod", () => {
  const args = vantageServerArgs({ ...nether, prebake: true });
  assert.equal(args[args.indexOf("--prebake") + 1], "on");
  assert.equal(args.includes("--lod"), false);
});

test("live bake slots reserve capacity only while background warm-up runs", () => {
  assert.equal(vantageServerBakeSlots(1, undefined), 2);
  assert.equal(vantageServerBakeSlots(2, true), 3);
  assert.equal(vantageServerBakeSlots(1, false), 1);
});

test("vantageServerArgs asks to keep the nether's lid when the cut is cleared", () => {
  const args = vantageServerArgs({ ...nether, dimension: "nether", ceiling: null });
  assert.equal(args[args.indexOf("--ceiling") + 1], "keep");
});

test("vantageServerArgs prefers the roster over the focus file", () => {
  // A roster steers prebake at the people in it, so passing both would only
  // ever aim at the same points twice.
  const args = vantageServerArgs({
    ...nether,
    focusFile: "/cache/world.focus.json",
    playersFile: "/cache/world.players.json",
  });
  assert.equal(
    args[args.indexOf("--players-file") + 1],
    "/cache/world.players.json",
  );
  assert.ok(!args.includes("--focus-file"));
});

test("vantageServerArgs omits every flag it wasn't given", () => {
  // The sidecar exits on an unknown flag, so "no capability" has to mean
  // "no argument", not "the default value spelled out".
  const args = vantageServerArgs(nether);
  for (const flag of [
    "--dimension",
    "--ceiling",
    "--prebake",
    "--lod",
    "--players-file",
    "--focus-file",
  ]) {
    assert.ok(!args.includes(flag), `${flag} must not appear`);
  }
});

test("describeSidecarExit reports signal, OOM hint, and last output", () => {
  const killed = describeSidecarExit(null, "SIGKILL", ["scan: 4 regions"]);
  assert.match(killed, /was killed by SIGKILL/);
  assert.match(killed, /restarts it automatically/);
  assert.match(killed, /out-of-memory killer/);
  assert.match(killed, /scan: 4 regions/);

  const plain = describeSidecarExit(3, null, []);
  assert.match(plain, /exited with code 3/);
  assert.doesNotMatch(plain, /out-of-memory/);
  assert.doesNotMatch(plain, /Last output/);
});

test("memory exits enter the low-memory recovery path", () => {
  assert.equal(isLikelyMemoryExit(null, "SIGKILL"), true);
  assert.equal(isLikelyMemoryExit(null, null), true);
  assert.equal(isLikelyMemoryExit(1, null, "error: OutOfMemory"), true);
  assert.equal(isLikelyMemoryExit(3, null, "invalid world"), false);
});

test("supportsLiveServer gates on the 0.7.0 server data plane", () => {
  assert.equal(supportsLiveServer("0.7.0"), true);
  assert.equal(supportsLiveServer("0.8.3"), true);
  assert.equal(supportsLiveServer("1.0.0"), true);
  assert.equal(supportsLiveServer("0.6.0"), false);
  assert.equal(supportsLiveServer("0.5.0"), false);
  // Unknown versions (VANTAGE_BIN dev overrides) are assumed current.
  assert.equal(supportsLiveServer("unknown"), true);
  assert.equal(supportsLiveServer(""), true);
});

test("capabilitiesFromVersion gates each flag on the release that shipped it", () => {
  assert.deepEqual(capabilitiesFromVersion("0.13.0"), {
    memoryBudget: true,
    prebake: true,
    lodToggle: true,
    focusFile: true,
    dimensions: true,
    livePlayers: true,
  });
  // `--lod` is three releases newer than `--prebake`: passing it here would
  // be the unknown-flag exit this table exists to prevent.
  assert.deepEqual(capabilitiesFromVersion("0.11.2"), {
    memoryBudget: true,
    prebake: true,
    lodToggle: false,
    focusFile: true,
    dimensions: true,
    livePlayers: false,
  });
  // A sidecar that has the live server but not the flags must not be given
  // them: an unknown flag exits the process instead of being ignored.
  assert.deepEqual(capabilitiesFromVersion("0.9.0"), {
    memoryBudget: true,
    prebake: false,
    lodToggle: false,
    focusFile: false,
    dimensions: false,
    livePlayers: false,
  });
  assert.deepEqual(capabilitiesFromVersion("1.0.0"), {
    memoryBudget: true,
    prebake: true,
    lodToggle: true,
    focusFile: true,
    dimensions: true,
    livePlayers: true,
  });
  // A custom VANTAGE_BIN has no sibling .version, so it reads as "unknown".
  // That is not a yes — guessing wrong crash-loops the sidecar.
  assert.equal(capabilitiesFromVersion("unknown"), null);
  assert.equal(capabilitiesFromVersion(""), null);
});

// Abridged from the real `vantage --help`, keeping the flags Beacon gates on.
const FULL_HELP = [
  "vantage render <dir> [--dimension all|overworld|nether|end|<list>] [--ceiling <y>|keep]",
  "                     [--memory <MiB>] [--gz <1..12>] [--players on|off]",
  "vantage server <dir> [--dimension <name>] [--ceiling <y>|keep]",
  "                     [--prebake on|off] [--lod on|off] [--players on|off]",
  "                     [--focus-file <path>] [--players-file <path>]",
].join("\n");

test("capabilitiesFromHelp reads the flags out of the usage text", () => {
  assert.deepEqual(capabilitiesFromHelp(FULL_HELP), {
    memoryBudget: true,
    prebake: true,
    lodToggle: true,
    focusFile: true,
    dimensions: true,
    livePlayers: true,
  });
  // A build with only the newest flag still fails every capability that
  // needs an older one.
  assert.deepEqual(capabilitiesFromHelp("vantage server <dir> [--lod on|off]"), {
    memoryBudget: false,
    prebake: false,
    lodToggle: true,
    focusFile: false,
    dimensions: false,
    livePlayers: false,
  });
});

test("capabilitiesFromHelp requires every flag a capability turns on", () => {
  // Turning `dimensions` on also passes --ceiling, and `livePlayers` also
  // passes the batch renderer's --players. A build with
  // the headline flag but not its companion would hit the unknown-flag exit
  // this probe exists to avoid, so a partial answer has to read as "no".
  // `replaceAll`: --ceiling is documented on both the render and the server
  // usage lines, and either one proves the binary knows the flag.
  assert.equal(
    capabilitiesFromHelp(FULL_HELP.replaceAll("[--ceiling <y>|keep]", "")).dimensions,
    false,
  );
  assert.equal(
    capabilitiesFromHelp(FULL_HELP.replace("[--prebake on|off] ", "")).prebake,
    false,
  );
  assert.equal(
    capabilitiesFromHelp(FULL_HELP.replace("[--lod on|off] ", "")).lodToggle,
    false,
  );
  assert.equal(
    capabilitiesFromHelp(FULL_HELP.replaceAll("[--players on|off]", "")).livePlayers,
    false,
  );
});

test("capabilitiesFromHelp does not mistake --players-file for --players", () => {
  // A substring test would read the longer flag as the shorter one and pass
  // `--players` to a binary that has no such flag.
  assert.equal(
    capabilitiesFromHelp("vantage server <dir> [--players-file <path>]").livePlayers,
    false,
  );
});

test("resolveVantageCapabilities only probes when the version can't answer", async () => {
  const probed: string[] = [];
  const all = {
    memoryBudget: true,
    prebake: true,
    lodToggle: true,
    focusFile: true,
    dimensions: true,
    livePlayers: true,
  };
  const probe = async (binary: string) => {
    probed.push(binary);
    return all;
  };
  const install = (version: string) => ({ binary: "/custom/vantage", version });

  assert.deepEqual(await resolveVantageCapabilities(install("0.13.0"), probe), all);
  assert.deepEqual(await resolveVantageCapabilities(install("0.9.0"), probe), {
    memoryBudget: true,
    prebake: false,
    lodToggle: false,
    focusFile: false,
    dimensions: false,
    livePlayers: false,
  });
  assert.deepEqual(probed, [], "a parseable version must not spawn anything");

  assert.deepEqual(await resolveVantageCapabilities(install("unknown"), probe), all);
  assert.deepEqual(probed, ["/custom/vantage"]);
});

test("probeVantageCapabilities fails closed on a binary it cannot run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vantage-probe-"));
  const none = {
    memoryBudget: false,
    prebake: false,
    lodToggle: false,
    focusFile: false,
    dimensions: false,
    livePlayers: false,
  };
  try {
    // Missing binary, and a real executable whose help lacks the flags: both
    // resolve to nothing rather than rejecting, because the supervisor treats
    // this as "run the map the old way", not as a startup failure.
    assert.deepEqual(await probeVantageCapabilities(join(dir, "nope-xyz")), none);
    assert.deepEqual(await probeVantageCapabilities(process.execPath), none);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// The positive path needs an executable stub. A shebang script is the
// portable-enough way to get one; on Windows `spawn` refuses .cmd/.bat
// without a shell, and the real target is a .exe, so there is nothing
// representative to stub there. CI runs Linux, so this path is covered.
test(
  "probeVantageCapabilities detects flags in help printed on stderr",
  { skip: process.platform === "win32" ? "needs a POSIX shebang stub" : false },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "vantage-probe-"));
    // Real `vantage --help` exits 0 and prints usage on *stderr* (Zig's
    // debug writer), so a probe reading only stdout would always say no.
    const stub = async (name: string, usage: string) => {
      const path = join(dir, name);
      await writeFile(path, `#!/bin/sh
echo '${usage}' >&2
`, { mode: 0o755 });
      return path;
    };
    try {
      // The same abridged usage `capabilitiesFromHelp` is tested against, so
      // the two can't drift on what a current binary looks like — a stub
      // listing only the headline flags would now read as an older build.
      const modern = await stub("modern", FULL_HELP);
      assert.deepEqual(await probeVantageCapabilities(modern), {
        memoryBudget: true,
        prebake: true,
        lodToggle: true,
        focusFile: true,
        dimensions: true,
        livePlayers: true,
      });

      const old = await stub("old", "vantage server [--lod on|off]");
      assert.deepEqual(await probeVantageCapabilities(old), {
        memoryBudget: false,
        prebake: false,
        lodToggle: true,
        focusFile: false,
        dimensions: false,
        livePlayers: false,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

// Long-running `vantage server` sidecar — the live multiplayer map data
// plane (Vantage protocol v1). Where vantage-process.ts runs one-shot
// batch passes, this keeps one continuous process beside the game server:
// it scans the world for region changes, bakes geometry lazily per
// requested tile, and answers the GET-only protocol web proxies to
// players behind their existing sessions.
//
// Trust boundary (see Vantage's docs/server.md): the sidecar binds
// non-loopback inside this container so web can reach it across the
// compose network, which requires a >=32-byte bearer. The runner mints
// that bearer per start from the CSPRNG, hands it to the child through
// the environment only (never argv, never logs), and exposes it to the
// `map.liveAccess` verb so web can attach it after validating a player
// session. Vantage itself holds read-only world access and no identity.
//
// The child is wrapped in the same `nice`/`ionice` deprioritisation as
// batch passes: on-demand bakes yield CPU and disk to the game.

import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";

import type { MapDimensionKey } from "@beacon/shared/map-dimensions";
import {
  parseVantageVersion,
  vantageSupports,
} from "@beacon/shared/vantage-version";

import { resolveRenderSpawn, terminateChild } from "./render-process.js";
import { classifyVantageLogLine } from "./vantage-process.js";
import type { MapState } from "./map-status.js";
import { VANTAGE_BIN } from "./vantage-paths.js";

export type VantageServerOptions = {
  // The world save dir (the one with level.dat), inside DATA_DIR.
  saveDir: string;
  // Extracted client assets — the `assets/minecraft` dir (vantage-assets.ts).
  assetsDir: string;
  // On-demand tile cache (vantage-paths.ts vantageServerCacheDir).
  cacheDir: string;
  port: number;
  scanIntervalSeconds: number;
  renderThreadCount: number;
  memoryMiB?: number;
  tileChunks: number;
  radiusChunks: number;
  lightQuality: "flat" | "smooth";
  biomeBlend: boolean;
  caveY: number | null;
  gzipLevel: number;
  // Which dimension this process streams (`--dimension`). Protocol v1 serves
  // one per session, so a multi-dimension map is several of these. Omitted on
  // Vantage builds that predate the flag, which stream the overworld.
  dimension?: MapDimensionKey;
  // The nether's roof cut (`--ceiling`), in world Y. Only ever set on the
  // nether's own process, where Vantage takes a numeric cut literally; null
  // asks for `keep` (the full sealed column). Omitted elsewhere.
  ceiling?: number | null;
  // Background prebake. On (Vantage's default) for the dimension people
  // actually watch; off for the rest, so a nether nobody has opened costs its
  // metadata scan and nothing else. Omitted leaves Vantage's default.
  prebake?: boolean;
  // The live low-resolution pyramid (`--lod`, Vantage 0.13.0+). Beacon runs
  // it off: 0.14's live manifest advertises `.vlr` tiles its own authenticated
  // server refuses to serve. Omitted leaves Vantage's default.
  lod?: boolean;
  // Where map-focus.ts publishes the online players' positions, so the
  // sidecar's background prebake warms tiles around them instead of
  // spiralling out from spawn. Omitted for Vantage builds that predate the
  // flag, and redundant when `playersFile` is set (a roster steers prebake
  // too).
  focusFile?: string;
  // Where map-players.ts publishes the online roster, which the sidecar
  // serves at `players.json` *and* warms tiles around. Omitted when the
  // operator turned live players off, or on builds that predate the flag —
  // and that omission is what keeps the roster off the map.
  playersFile?: string;
  binary?: string;
  // Prefixes this process's log lines, so three concurrent sidecars stay
  // distinguishable in `just logs admin-rpc`.
  label?: string;
  // Runtime state sink — the runner narrates its lifecycle (initializing →
  // ready, crashed + backoff) into the shared map status store through this.
  onStatus: (state: MapState, message: string, exitCode?: number | null) => void;
};

export type VantageServerHandle = {
  stop: () => Promise<void>;
  readonly port: number;
  // The internal bearer for this runner's lifetime. Stable across crash
  // restarts so web's cached credential survives a sidecar bounce.
  readonly token: string;
};

const TOKEN_ENV = "VANTAGE_SERVER_TOKEN";
// 33 random bytes -> 44 base64 chars, comfortably past the sidecar's
// 32-byte minimum for a non-loopback bind.
const TOKEN_BYTES = 33;

const HEALTH_POLL_MS = 500;
const HEALTH_TIMEOUT_MS = 60_000;
// A child that stays healthy this long earns a fresh backoff ladder.
const STABLE_UPTIME_MS = 60_000;
const BACKOFF_BASE_MS = 2_000;
// Repeated deterministic crashes must not turn into a permanent resource
// storm beside Minecraft. Healthy uptime resets the ladder; otherwise it
// stretches to five minutes while the status stays actionable.
const BACKOFF_MAX_MS = 5 * 60_000;

// CLI argv for the sidecar. Pure + exported for tests. `--host 0.0.0.0`
// is deliberate: web is in a sibling container, and the bearer (required
// by Vantage for any non-loopback bind) plus the compose network are the
// reachability boundary.
export function vantageServerArgs(
  opts: Pick<
    VantageServerOptions,
    | "saveDir"
    | "assetsDir"
    | "cacheDir"
    | "port"
    | "scanIntervalSeconds"
    | "renderThreadCount"
    | "memoryMiB"
    | "tileChunks"
    | "radiusChunks"
    | "lightQuality"
    | "biomeBlend"
    | "caveY"
    | "gzipLevel"
    | "dimension"
    | "ceiling"
    | "prebake"
    | "lod"
    | "focusFile"
    | "playersFile"
  >,
): string[] {
  const args = [
    "server",
    opts.saveDir,
    "--assets",
    opts.assetsDir,
    "--out",
    opts.cacheDir,
    "--host",
    "0.0.0.0",
    "--port",
    String(opts.port),
    "--token-env",
    TOKEN_ENV,
    "--scan-interval",
    String(opts.scanIntervalSeconds),
    // `--threads` is Vantage's bake-slot ceiling. When prebake is active it
    // can occupy all but one slot, so reserve one for a viewer. An on-demand
    // only sidecar has no background worker to reserve against and receives
    // the configured count verbatim — important for secondary dimensions and
    // OOM recovery, which otherwise paid for an unrequested extra arena.
    "--threads",
    String(vantageServerBakeSlots(opts.renderThreadCount, opts.prebake)),
  ];
  // Vantage's own server default is based on physical host RAM, unaware that
  // Minecraft shares the machine. Current releases always receive this cap;
  // it is omitted only for an older/custom binary whose help lacks the flag.
  if (opts.memoryMiB !== undefined) {
    args.push("--memory", String(opts.memoryMiB));
  }
  args.push(
    "--tile-chunks",
    String(opts.tileChunks),
    "--light",
    opts.lightQuality,
    "--biome-blend",
    opts.biomeBlend ? "on" : "off",
    "--caves",
    opts.caveY === null ? "full" : String(opts.caveY),
    "--gz",
    String(opts.gzipLevel),
  );
  if (opts.radiusChunks > 0) args.push("--radius", String(opts.radiusChunks));
  if (opts.dimension) args.push("--dimension", opts.dimension);
  if (opts.ceiling !== undefined) {
    args.push("--ceiling", opts.ceiling === null ? "keep" : String(opts.ceiling));
  }
  if (opts.prebake !== undefined) {
    args.push("--prebake", opts.prebake ? "on" : "off");
  }
  // Vantage 0.14 advertises LOD `.vlr` artifacts in its live manifest but its
  // authenticated `server` allowlist rejects those same paths. The web and
  // Desktop viewers then retry a permanent 400 on every load. Disable that
  // unusable pyramid at the source: it removes wasted bake/memory work and
  // keeps the manifest honest until Vantage's protocol server supports the
  // artifacts it advertises. Scheduled renders are unaffected. `--lod` landed
  // in 0.13.0, three releases after `--prebake`, so it carries its own gate —
  // the two are not one capability.
  if (opts.lod !== undefined) {
    args.push("--lod", opts.lod ? "on" : "off");
  }
  // A roster already steers prebake at the people in it, so the two flags
  // together would only ever aim at the same points twice.
  if (opts.playersFile) args.push("--players-file", opts.playersFile);
  else if (opts.focusFile) args.push("--focus-file", opts.focusFile);
  return args;
}

export function vantageServerBakeSlots(
  renderThreadCount: number,
  prebake: boolean | undefined,
): number {
  return Math.max(1, renderThreadCount + (prebake === false ? 0 : 1));
}

// Whether an installed Vantage speaks the server data plane. Unknown
// versions (VANTAGE_BIN dev overrides) are assumed current; parseable
// versions gate on 0.7.0, where `vantage server` shipped.
export function supportsLiveServer(version: string): boolean {
  return vantageSupports(version, "liveServer");
}

// What the installed Vantage lets Beacon ask for. Every entry here gates a
// *flag*, which is why none of them may be guessed optimistically: an older
// binary rejects an unknown flag and exits immediately, so a wrong guess
// crash-loops the map rather than degrading.
export type VantageMapCapabilities = {
  // `--memory` (0.5.0): bound concurrent native tile working sets.
  memoryBudget: boolean;
  // `--prebake` (0.10.0): control background warm-up.
  prebake: boolean;
  // `--lod` (0.13.0): turn the live low-resolution pyramid off. Three
  // releases newer than `--prebake`, so it is its own capability.
  lodToggle: boolean;
  // `--focus-file` (0.10.0): point background prebake at the players.
  focusFile: boolean;
  // `--dimension` (0.11.0): stream the nether and the end. Batch renders
  // write every dimension and a `world.json` index from the same release.
  dimensions: boolean;
  // `--players-file` (0.13.0): serve the live roster the map draws.
  livePlayers: boolean;
};

const NO_CAPABILITIES: VantageMapCapabilities = {
  memoryBudget: false,
  prebake: false,
  lodToggle: false,
  focusFile: false,
  dimensions: false,
  livePlayers: false,
};

// Capabilities implied by a *parseable* version. Null means the version
// string says nothing: `readVersion` only knows the sibling `.version` file
// the installer writes, so a custom VANTAGE_BIN always reads as "unknown".
export function capabilitiesFromVersion(
  version: string,
): VantageMapCapabilities | null {
  if (parseVantageVersion(version) === null) return null;
  return {
    memoryBudget: vantageSupports(version, "memoryBudget"),
    prebake: vantageSupports(version, "prebake"),
    lodToggle: vantageSupports(version, "lodToggle"),
    focusFile: vantageSupports(version, "focusFile"),
    dimensions: vantageSupports(version, "dimensions"),
    livePlayers: vantageSupports(version, "livePlayers"),
  };
}

// The same capabilities read out of the binary's own usage text. One probe
// answers the whole set, so a custom build costs a single `--help` rather than
// one spawn per flag.
//
// Each capability requires *every* flag it lets Beacon pass, not just the one
// it is named after: `dimensions` also passes `--ceiling`, and `livePlayers`
// also passes the batch renderer's `--players`.
// A half-finished build that has one and not its companion would otherwise
// hit the exact unknown-flag exit this probe exists to avoid — so a partial
// answer reads as "no" and Beacon runs as it did before those flags existed.
export function capabilitiesFromHelp(help: string): VantageMapCapabilities {
  // `--players` is a prefix of `--players-file`, so a plain substring test
  // would find the wrong flag. Match the flag then refuse a longer name.
  const has = (flag: string) => new RegExp(`${flag}\\b(?!-)`).test(help);
  return {
    memoryBudget: has("--memory"),
    prebake: has("--prebake"),
    lodToggle: has("--lod"),
    focusFile: has("--focus-file"),
    dimensions: has("--dimension") && has("--ceiling"),
    livePlayers: has("--players-file") && has("--players"),
  };
}

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_OUTPUT_LIMIT = 64 * 1024;

// Ask the binary which flags it has. `--help` exits 0 and prints through
// Zig's debug writer, i.e. stderr, so both streams are collected. A probe
// that fails for any reason reports no capabilities: Beacon then runs the
// map exactly as it did before those flags existed.
export function probeVantageCapabilities(
  binary: string,
): Promise<VantageMapCapabilities> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let output = "";
    const done = (value: VantageMapCapabilities) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };

    let child: ChildProcess;
    try {
      child = spawn(binary, ["--help"], { stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      done(NO_CAPABILITIES);
      return;
    }
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      done(NO_CAPABILITIES);
    }, PROBE_TIMEOUT_MS);
    const collect = (chunk: unknown) => {
      if (output.length < PROBE_OUTPUT_LIMIT) output += String(chunk);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", () => done(NO_CAPABILITIES));
    child.once("close", () => done(capabilitiesFromHelp(output)));
  });
}

// The supervisor's question: what may this install be asked for?
export async function resolveVantageCapabilities(
  install: { binary: string; version: string },
  probe: (binary: string) => Promise<VantageMapCapabilities> = probeVantageCapabilities,
): Promise<VantageMapCapabilities> {
  return capabilitiesFromVersion(install.version) ?? probe(install.binary);
}

// Starts the sidecar and keeps it alive: health-gates each start, restarts
// on crash with exponential backoff, and reports every transition through
// `onStatus`. Resolved synchronously with a handle; the first `ready`
// arrives via the status sink once /v1/health answers.
export function startVantageServer(
  opts: VantageServerOptions,
): VantageServerHandle {
  const binary = opts.binary ?? VANTAGE_BIN;
  const token = randomBytes(TOKEN_BYTES).toString("base64");
  const tag = opts.label ? `vantage-server:${opts.label}` : "vantage-server";

  let stopped = false;
  let child: ChildProcess | null = null;
  let restartTimer: NodeJS.Timeout | null = null;
  let attempt = 0;
  // An OOM/SIGKILL proves the configured steady-state is not safe on this
  // host. Keep the same persistent cache and bearer, but retry this handle in
  // on-demand-only, single-slot mode until an operator reapplies settings.
  // That makes opening the map recover instead of recreating the same spike.
  let lowMemoryMode = false;
  // Whether that recovery can actually pause warm-up, or only drop to one
  // bake slot — a binary too old for `--prebake` gets the honest wording.
  const recoveryPausesWarmUp = opts.prebake !== undefined;

  const launch = async (): Promise<void> => {
    if (stopped) return;
    if (!existsSync(binary)) {
      opts.onStatus(
        "binary-missing",
        `Vantage binary missing at ${binary}. Re-apply the map settings or correct VANTAGE_BIN.`,
        null,
      );
      return;
    }
    try {
      await mkdir(opts.cacheDir, { recursive: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      opts.onStatus("crashed", `Couldn't prepare the live map cache: ${message}`, null);
      scheduleRestart();
      return;
    }
    if (stopped) return;

    const startedAt = Date.now();
    // Recovery may only turn down knobs this binary already accepts. Forcing
    // `prebake: false` onto a sidecar whose version never got `--prebake`
    // would replace an occasional OOM with a permanent unknown-flag exit.
    const runtimeOptions = lowMemoryMode
      ? {
          ...opts,
          renderThreadCount: 1,
          ...(opts.prebake === undefined ? {} : { prebake: false }),
        }
      : opts;
    const { command, args } = resolveRenderSpawn(vantageServerArgs(runtimeOptions), {
      command: binary,
    });
    const proc = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: opts.cacheDir,
      env: { ...process.env, [TOKEN_ENV]: token },
    });
    child = proc;

    let failure: { state: MapState; message: string } | null = null;
    const tail: string[] = [];
    const onLine = (line: string, source: "stdout" | "stderr") => {
      if (!line.trim()) return;
      console.log(`[${tag}:${source}] ${line}`);
      tail.push(line.trim());
      if (tail.length > OUTPUT_TAIL_LINES) tail.shift();
      const transition = classifyVantageLogLine(line);
      if (transition) failure = transition;
    };
    pipeLines(proc.stdout!, (l) => onLine(l, "stdout"));
    pipeLines(proc.stderr!, (l) => onLine(l, "stderr"));

    proc.once("error", (err) => {
      console.error(`[${tag}] spawn error: ${err.message}`);
      if (stopped || child !== proc) return;
      child = null;
      opts.onStatus("crashed", `Failed to spawn Vantage server: ${err.message}`, null);
      scheduleRestart();
    });

    proc.once("exit", (code, signal) => {
      const uptimeMs = Date.now() - startedAt;
      console.log(
        `[${tag}] exited code=${code} signal=${signal} uptime=${(uptimeMs / 1000).toFixed(1)}s`,
      );
      if (stopped || child !== proc) return;
      child = null;
      const classified = failure;
      const memoryExit = isLikelyMemoryExit(code, signal, classified?.message);
      // A memory exit usually arrives *after* real work, so crediting its
      // uptime as "stable" would reset the ladder every time and turn the
      // backoff this exists for back into a two-second resource loop. Only a
      // non-memory crash earns a fresh ladder.
      if (uptimeMs >= STABLE_UPTIME_MS && !memoryExit) attempt = 0;
      if (memoryExit) {
        lowMemoryMode = true;
      }
      const message = classified?.message ?? describeSidecarExit(code, signal, tail);
      opts.onStatus(
        classified?.state ?? "crashed",
        memoryExit && classified
          ? `${message} Beacon retries the live sidecar with one bake slot${
              recoveryPausesWarmUp ? " and background warm-up paused" : ""
            }.`
          : message,
        code,
      );
      scheduleRestart();
    });

    // Health-gate readiness: /v1/health is public and answers as soon as the
    // listener is up. The world may still be scanning — that's fine, the
    // manifest reports its own progress to the viewer.
    const healthy = await waitForHealth(opts.port, () => stopped || child !== proc);
    if (stopped || child !== proc) return;
    if (healthy) {
      opts.onStatus(
        "ready",
        lowMemoryMode
          ? `Live map recovered in low-memory mode: one bake slot${
              recoveryPausesWarmUp ? ", background warm-up paused" : ""
            }. Tiles still bake on demand; re-apply map settings to try the configured limits again.`
          : "Live map is streaming. Tiles bake on demand and world changes appear automatically.",
        null,
      );
    } else {
      // Not answering within the window: treat as wedged, recycle.
      console.warn(`[${tag}] health check never passed; recycling child`);
      const wedged = child;
      child = null;
      await terminateChild(wedged);
      if (stopped) return;
      opts.onStatus(
        "crashed",
        "The live map sidecar started but never answered its health check. Beacon retries automatically.",
        null,
      );
      scheduleRestart();
    }
  };

  const scheduleRestart = () => {
    if (stopped || restartTimer) return;
    attempt += 1;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (attempt - 1));
    console.log(`[${tag}] restarting in ${(delay / 1000).toFixed(0)}s (attempt ${attempt})`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      void launch();
    }, delay);
  };

  void launch();

  return {
    port: opts.port,
    token,
    stop: async () => {
      stopped = true;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      const proc = child;
      child = null;
      if (proc) await terminateChild(proc);
    },
  };
}

async function waitForHealth(
  port: number,
  cancelled: () => boolean,
): Promise<boolean> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (cancelled()) return false;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) return true;
    } catch {
      // Listener not up yet — keep polling.
    }
    await sleep(HEALTH_POLL_MS);
  }
  return false;
}

const OUTPUT_TAIL_LINES = 8;

// One human-readable line for a sidecar that died without a classified
// failure. Exported for tests. Mirrors the batch pass's describeCrash but
// speaks about the long-running server: the OOM remedy is the admin map
// panel's memory-relevant knobs, and admin-rpc restarts it automatically.
export function describeSidecarExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  tail: readonly string[],
): string {
  const how = signal
    ? `was killed by ${signal}`
    : code !== null
      ? `exited with code ${code}`
      : "exited without a code";
  const oomHint =
    signal === "SIGKILL" || (code === null && signal === null)
      ? " This is usually the out-of-memory killer — Beacon retries in low-memory mode; lower the map memory budget or thread count if it recurs."
      : "";
  const lastWords =
    tail.length > 0 ? ` Last output: “${tail[tail.length - 1]}”` : "";
  return `The live map sidecar ${how}. Beacon restarts it automatically.${oomHint}${lastWords}`;
}

export function isLikelyMemoryExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  message?: string,
): boolean {
  return (
    signal === "SIGKILL" ||
    (code === null && signal === null) ||
    /out of memory|outofmemory/i.test(message ?? "")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pipeLines(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
): void {
  const rl = createInterface({ input: stream });
  rl.on("line", onLine);
}

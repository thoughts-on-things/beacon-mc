// One-shot render-pass primitive for the embedded Vantage generator.
//
// Mirrors render-process.ts: the shared render scheduler
// (render-scheduler.ts `startRenderScheduler`) drives these passes on a
// timer with the same mtime change gate, injected via its `runPass` seam.
// One pass = one `vantage render <save>` invocation that re-bakes every
// populated tile and exits (Vantage has no incremental mode yet — passes
// are fast, but the change gate is what keeps an idle world free).
//
// The process is wrapped in `nice`/`ionice` deprioritisation
// (resolveRenderSpawn) so a pass yields CPU and disk to
// the game. Vantage renders with internal parallelism but no JVM: no heap
// tuning needed.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";

import {
  resolveRenderSpawn,
  type RenderPassResult,
} from "./render-process.js";
import type { MapRenderProgress, MapState } from "./map-status.js";
import { VANTAGE_BIN } from "./vantage-paths.js";

export type VantageRenderPassOptions = {
  // The world save dir (the one with level.dat), inside DATA_DIR.
  saveDir: string;
  // Extracted client assets — the `assets/minecraft` dir (vantage-assets.ts).
  assetsDir: string;
  // Where manifest.json + tiles land (vantage-paths.ts vantageOutputDir).
  outDir: string;
  // Bound native parallelism to the operator's shared map-renderer setting so
  // Vantage yields the same predictable CPU budget as Vantage.
  renderThreadCount: number;
  // Explicit native tile-working-set budget. Omitted only for a pinned binary
  // older than the flag; current releases must not derive this from total host
  // RAM because Minecraft shares the machine.
  memoryMiB?: number;
  tileChunks: number;
  radiusChunks: number;
  lightQuality: "flat" | "smooth";
  biomeBlend: boolean;
  caveY: number | null;
  gzipLevel: number;
  // Restrict the pass to the overworld (`--dimension overworld`). Undefined
  // renders every dimension the save has, which is Vantage 0.11.0's default
  // and what produces the `world.json` index the viewer's dimension picker
  // reads. Left undefined on builds that predate the flag, which only ever
  // rendered the overworld anyway.
  dimension?: "overworld";
  // The nether's roof cut (`--ceiling`); null asks for `keep`. Whole-save
  // passes apply it only to dimensions that have a lid, so it is safe to
  // pass alongside every other dimension. Undefined on pre-0.11.0 builds.
  ceiling?: number | null;
  // Whether the pass writes its own `players.json` snapshot of the save's
  // last-known player positions. Beacon says no and publishes the live
  // roster itself (map-players.ts): a batch snapshot is "where everyone who
  // ever logged in was last standing", which is a different disclosure from
  // "who is online right now". Undefined on builds without the flag.
  savePlayers?: boolean;
  binary?: string;
  onChild?: (child: ChildProcess) => void;
  // Receives each parsed `rendering tiles [n/m]` progress line, same shape
  // as the Vantage pass so the shared scheduler can feed the status store.
  onProgress?: (progress: Omit<MapRenderProgress, "updatedAt">) => void;
};

// CLI argv for one pass. Pure + exported for tests.
export function vantageRenderArgs(
  opts: Pick<
    VantageRenderPassOptions,
    | "saveDir"
    | "assetsDir"
    | "outDir"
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
    | "savePlayers"
  >,
): string[] {
  const args = [
    "render",
    opts.saveDir,
    "--assets",
    opts.assetsDir,
    "--out",
    opts.outDir,
    "--threads",
    String(opts.renderThreadCount),
  ];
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
  if (opts.savePlayers !== undefined) {
    args.push("--players", opts.savePlayers ? "on" : "off");
  }
  return args;
}

// Vantage's plain progress line, emitted whenever its stderr is piped
// (vantage >= 0.1.2): `rendering tiles [8/81]`.
const VANTAGE_PROGRESS_PATTERN =
  /rendering tiles \[(?<done>\d+)\/(?<total>\d+)\]\s*$/i;

// Parses one Vantage output line into the shared progress shape, or null
// when the line isn't a progress line. Exported for tests.
export function parseVantageProgressLine(
  line: string,
): Omit<MapRenderProgress, "updatedAt"> | null {
  const match = line.match(VANTAGE_PROGRESS_PATTERN);
  if (!match?.groups) return null;
  const done = Number(match.groups.done);
  const total = Number(match.groups.total);
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  return {
    task: `Rendering tiles (${done}/${total})`,
    percent: Math.max(0, Math.min(100, (done / total) * 100)),
    eta: null,
  };
}

// Failure classification for a pass's output. Vantage prints short
// actionable errors to stderr; only the ones that imply a distinct
// operator remedy get their own state. Exported for tests.
export function classifyVantageLogLine(
  line: string,
): { state: MapState; message: string } | null {
  if (/no Minecraft region files found/i.test(line)) {
    return {
      state: "world-load-failed",
      message:
        "Vantage found no region files for this world yet. The map will start once terrain generates.",
    };
  }
  if (/no extracted assets found|NoAssets/i.test(line)) {
    return {
      state: "missing-resources",
      message:
        "Vantage's Minecraft assets are missing. admin-rpc re-downloads them on the next renderer restart.",
    };
  }
  // A Zig panic or allocation failure is a crash with the reason right in
  // the line — carry it into the status instead of a bare exit code.
  if (/\bpanic: |error: OutOfMemory|out of memory/i.test(line)) {
    return {
      state: "crashed",
      message: /OutOfMemory|out of memory/i.test(line)
        ? `Vantage ran out of memory (“${line.trim()}”). Lower the Vantage memory budget, tile span, or render thread count; only raise the budget when the host has spare RAM.`
        : `Vantage crashed: “${line.trim()}”. Check the admin-rpc logs for the full trace.`,
    };
  }
  return null;
}

// Runs a single Vantage render pass to completion. Resolves (never
// rejects) with the same typed result shape as the Vantage pass, so the
// shared scheduler treats both engines identically.
export async function runVantageRenderPass(
  opts: VantageRenderPassOptions,
): Promise<RenderPassResult> {
  const binary = opts.binary ?? VANTAGE_BIN;
  if (!existsSync(binary)) {
    return {
      ok: false,
      state: "binary-missing",
      message: `Vantage binary missing at ${binary}. Re-apply the map settings or correct VANTAGE_BIN.`,
      exitCode: null,
    };
  }
  await mkdir(opts.outDir, { recursive: true });

  return new Promise((resolve) => {
    const startedAt = Date.now();
    const { command, args } = resolveRenderSpawn(vantageRenderArgs(opts), {
      command: binary,
    });
    const proc = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: opts.outDir,
    });
    opts.onChild?.(proc);

    let failure: { state: MapState; message: string } | null = null;
    // The last few non-progress lines, kept so a crash message can carry
    // the actual reason instead of a bare exit code (Vantage writes
    // everything — including its death rattle — to stderr).
    const tail: string[] = [];
    const onLine = (line: string, source: "stdout" | "stderr") => {
      if (!line.trim()) return;
      console.log(`[vantage:${source}] ${line}`);
      const progress = parseVantageProgressLine(line);
      if (progress) {
        opts.onProgress?.(progress);
        return;
      }
      tail.push(line.trim());
      if (tail.length > OUTPUT_TAIL_LINES) tail.shift();
      const transition = classifyVantageLogLine(line);
      if (transition) failure = transition;
    };
    pipeLines(proc.stdout!, (l) => onLine(l, "stdout"));
    pipeLines(proc.stderr!, (l) => onLine(l, "stderr"));

    proc.on("exit", (code, signal) => {
      const ms = Date.now() - startedAt;
      console.log(
        `[vantage] render pass exited code=${code} signal=${signal} duration=${(ms / 1000).toFixed(1)}s`,
      );
      if (failure) {
        resolve({ ok: false, ...failure, exitCode: code });
        return;
      }
      if (code === 0) {
        resolve({ ok: true });
        return;
      }
      resolve({
        ok: false,
        state: "crashed",
        message: describeCrash(code, signal, tail),
        exitCode: code,
      });
    });

    proc.on("error", (err) => {
      console.error(`[vantage] spawn error: ${err.message}`);
      resolve({
        ok: false,
        state: "crashed",
        message: `Failed to spawn Vantage: ${err.message}`,
        exitCode: null,
      });
    });
  });
}

const OUTPUT_TAIL_LINES = 8;

// One human-readable line for a pass that died without a classified
// failure: how it died (signal beats exit code), the likely reason for a
// kill, and the last thing it said. Exported for tests.
export function describeCrash(
  code: number | null,
  signal: NodeJS.Signals | null,
  tail: readonly string[],
): string {
  const how = signal
    ? `was killed by ${signal}`
    : code !== null
      ? `exited with code ${code}`
      : "exited without a code";
  // SIGKILL (or a code-less death) on a render pass is almost always the
  // kernel OOM killer reaping the process mid-pass on a large world.
  const oomHint =
    signal === "SIGKILL" || (code === null && signal === null)
      ? " This is usually the out-of-memory killer — lower the Vantage memory budget, tile span, or render thread count; only raise the budget when the host has spare RAM."
      : "";
  const lastWords =
    tail.length > 0 ? ` Last output: “${tail[tail.length - 1]}”` : "";
  return `Vantage render pass ${how}.${oomHint}${lastWords}`;
}

function pipeLines(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
): void {
  const rl = createInterface({ input: stream });
  rl.on("line", onLine);
}

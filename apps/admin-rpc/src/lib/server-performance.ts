import type {
  ContainerResources,
  MemoryBudget,
  OptimizationSeverity,
  OptimizationTip,
  ServerMspt,
  ServerPerformance,
  ServerTps,
} from "@beacon/shared/server-performance";
import { minecraftMemoryLimit } from "@beacon/shared/memory";
import { MINECRAFT_HEAP_ENV_KEYS } from "@beacon/shared/server-env-spec";
import { parseTps } from "./world-pulse.js";
import { rconExecOrUnavailable } from "./rcon.js";
import { createDockerClient, parseInspect } from "./docker.js";
import { queryMinecraftStatus } from "./minecraft-status.js";
import { isSmartSleepActive } from "./smart-sleep.js";

// Strip Minecraft's legacy §-prefixed formatting codes from RCON replies.
function stripFormatting(raw: string): string {
  return raw.replace(/§./g, "");
}

// Paper's `mspt` reply reports avg/min/max tick times across three
// windows, e.g. "Server tick times (avg/min/max) from last 5s, 10s, 1m:
// 4.32/3.10/8.40, 4.50/3.20/9.10, 4.60/3.30/12.0". The literal header
// "(avg/min/max)" carries no digits so it never matches; we take the
// first numeric N/N/N triple: the most recent (5s) window. Returns null
// on any malformed read (older Paper without the command, RCON noise).
export function parseMspt(raw: string): ServerMspt | null {
  const clean = stripFormatting(raw);
  const match = clean.match(
    /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/,
  );
  if (!match) return null;
  const avg = Number(match[1]);
  const min = Number(match[2]);
  const max = Number(match[3]);
  if (![avg, min, max].every(Number.isFinite)) return null;
  return { avg, min, max };
}

// "2G" / "4096M" / "2048" → bytes. itzg accepts a JVM-style size suffix
// (G/M/K, case-insensitive); a bare number is megabytes per the image.
export function parseMemoryEnv(value: string | undefined): number | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*([gmk])?b?$/i);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = (match[2] ?? "m").toLowerCase();
  const scale = unit === "g" ? 2 ** 30 : unit === "k" ? 2 ** 10 : 2 ** 20;
  return Math.round(n * scale);
}

function parseIntEnv(value: string | undefined): number | null {
  if (!value) return null;
  const n = Number.parseInt(value.trim(), 10);
  return Number.isFinite(n) ? n : null;
}

const SEVERITY_RANK: Record<OptimizationSeverity, number> = {
  critical: 0,
  warning: 1,
  suggestion: 2,
};

const BYTES_PER_MIB = 2 ** 20;

export type OptimizationInput = {
  /** Resolved env of the running Minecraft container (itzg keys). */
  containerEnv: Record<string, string>;
  tps: ServerTps | null;
  mspt: ServerMspt | null;
  resources: ContainerResources;
};

// Pure: turns the server's own config plus the live sample into a sorted
// list of actionable recommendations. Most severe first. Empty when the
// server is healthy and nothing stands out.
export function buildOptimizationTips(
  input: OptimizationInput,
): OptimizationTip[] {
  const { containerEnv, tps, mspt, resources } = input;
  const tips: OptimizationTip[] = [];

  const viewDistance = parseIntEnv(containerEnv.VIEW_DISTANCE);
  const simDistance = parseIntEnv(containerEnv.SIMULATION_DISTANCE);
  const maxPlayers = parseIntEnv(containerEnv.MAX_PLAYERS);
  const memoryBytes = buildMemoryBudget(containerEnv, resources).minecraftHeapBytes;

  const severeLag =
    (tps != null && tps.m1 < 18) || (mspt != null && mspt.avg > 50);
  const minorLag = !severeLag && tps != null && tps.m1 < 19.5;

  if (severeLag) {
    const why = mspt != null
      ? `Ticks are averaging ${mspt.avg.toFixed(1)}ms (50ms is the budget for 20 TPS).`
      : tps != null
        ? `Tick rate has dropped to ${tps.m1.toFixed(1)} TPS.`
        : "The server is falling behind on ticks.";
    tips.push({
      id: "tick-severe",
      severity: "critical",
      title: "Server is behind on ticks",
      detail: `${why} Lower simulation distance first (it drives entity + redstone cost), then view distance, and check for entity-heavy farms.`,
    });
  } else if (minorLag) {
    tips.push({
      id: "tick-minor",
      severity: "warning",
      title: "Minor tick lag",
      detail: `Tick rate is ${tps!.m1.toFixed(1)} TPS: slightly under a full 20. Worth watching; trim simulation distance if it persists.`,
    });
  }

  // Tick spikes: the average is healthy but individual ticks blow past the
  // 50ms budget. This is what players feel as stutter / input lag — a low
  // worst-case tick, not a low average TPS. Skipped when sustained lag is
  // already flagged above (the spike is part of that story).
  const worstTickMs = mspt?.max ?? null;
  if (!severeLag && worstTickMs != null && worstTickMs >= 100) {
    tips.push({
      id: "tick-stall",
      severity: worstTickMs >= 250 ? "warning" : "suggestion",
      title: `Tick spikes (worst ${Math.round(worstTickMs)}ms)`,
      detail: `Average ticks are healthy, but individual ticks are spiking to ${Math.round(worstTickMs)}ms (50ms is the budget for 20 TPS). That stutter is what players feel as input lag — it doesn't show up in the smoothed TPS number. The usual causes are GC pauses (right-size the heap so collections are shorter) or a plugin doing work on the main thread; profile with spark to pin the exact cause.`,
    });
  }

  if (
    resources.memoryUsageBytes != null &&
    resources.memoryLimitBytes != null &&
    resources.memoryLimitBytes > 0
  ) {
    const ratio = resources.memoryUsageBytes / resources.memoryLimitBytes;
    if (ratio >= 0.9) {
      tips.push({
        id: "memory-pressure",
        severity: "warning",
        title: "Container memory is nearly full",
        detail: `Memory is at ${Math.round(ratio * 100)}% of the container limit. Raise the \`MEMORY\` env (and the container limit): a starved heap means long GC pauses and tick spikes.`,
      });
    }
  }

  // CPU near host capacity. cpuPercent is an all-cores figure (cores × per-core
  // %), so compare it against the host's core count, not a flat 100. When the
  // box saturates, the single main tick thread gets starved and the game
  // stutters even while average TPS still reads 20 — the same story as the
  // tick-spike tip, seen from the resource side.
  if (
    resources.cpuPercent != null &&
    resources.onlineCpus != null &&
    resources.onlineCpus > 0
  ) {
    const hostFrac = resources.cpuPercent / (resources.onlineCpus * 100);
    if (hostFrac >= 0.85) {
      const coresBusy = (resources.cpuPercent / 100).toFixed(1);
      tips.push({
        id: "cpu-saturation",
        severity: severeLag || minorLag ? "warning" : "suggestion",
        title: `CPU near capacity (${coresBusy} of ${resources.onlineCpus} cores)`,
        detail: `The container is using ~${Math.round(hostFrac * 100)}% of this host's ${resources.onlineCpus} CPU cores. Minecraft's main tick runs on one thread, so a saturated box starves it and causes stutter even when average TPS looks fine. The usual drivers on a small host are worldgen during exploration, a busy plugin, or GC on an oversized heap — lower simulation distance first, right-size the heap, and profile with spark to find the hot path. On a shared host, set \`MC_CPU_LIMIT\` so this beacon can't starve its neighbours.`,
      });
    }
  }

  if (simDistance != null && simDistance > 8) {
    tips.push({
      id: "sim-distance",
      severity: minorLag || severeLag ? "warning" : "suggestion",
      title: `Simulation distance is high (${simDistance})`,
      detail: `Simulation distance is the most expensive world setting: every chunk in range ticks entities, redstone, and crops. 6–8 is plenty for a social server; drop it before view distance.`,
    });
  }

  if (viewDistance != null && viewDistance > 12) {
    tips.push({
      id: "view-distance",
      severity: minorLag || severeLag ? "warning" : "suggestion",
      title: `View distance is high (${viewDistance})`,
      detail: `View distance ${viewDistance} loads a wide chunk radius per player. 8–12 looks fine and cuts chunk-load and memory cost; lower it if the player count is growing.`,
    });
  }

  if (
    memoryBytes != null &&
    maxPlayers != null &&
    maxPlayers >= 8 &&
    memoryBytes / maxPlayers < 256 * 2 ** 20
  ) {
    tips.push({
      id: "memory-per-player",
      severity: "suggestion",
      title: "Heap is thin for the player cap",
      detail: `${maxPlayers} player slots share a ${formatGiB(memoryBytes)} heap (~${formatMiB(memoryBytes / maxPlayers)} each). Raise \`MEMORY\` or lower \`MAX_PLAYERS\` so a full server still has GC headroom.`,
    });
  }

  // Oversized heap. The mirror of the thin-heap tip: a large heap relative to
  // the player cap mostly lengthens GC pauses (a bigger heap to walk) without
  // buying headroom, and commits RAM the OS could use for page cache. Kept
  // conservative — an absolute floor plus a generous per-slot budget — so a
  // legitimately large modded/many-player server isn't nagged.
  if (
    memoryBytes != null &&
    maxPlayers != null &&
    maxPlayers > 0 &&
    memoryBytes >= 8 * BYTES_PER_MIB * 1024 &&
    memoryBytes / maxPlayers > 1.5 * BYTES_PER_MIB * 1024
  ) {
    tips.push({
      id: "heap-oversized",
      severity: "suggestion",
      title: "Heap looks oversized for the player cap",
      detail: `This server runs a ${formatGiB(memoryBytes)} heap for ${maxPlayers} slots (~${formatGiB(memoryBytes / maxPlayers)} each). Unless you run heavy mods, a heap this large mainly lengthens GC pauses — which players feel as stutter — without helping throughput. A social Paper server is happy at 4–6G; lower \`MEMORY\` (and the container limit) to free RAM for the OS and page cache.`,
    });
  }

  return tips.sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
  );
}

export function buildMemoryBudget(
  containerEnv: Record<string, string>,
  resources: ContainerResources,
): MemoryBudget {
  const heaps = MINECRAFT_HEAP_ENV_KEYS.flatMap((key) => {
    const raw = containerEnv[key]?.trim();
    if (!raw) return [];
    const bytes = parseMemoryEnv(raw);
    return bytes == null ? [] : [{ key, raw, bytes }];
  });
  const heap = heaps.reduce<(typeof heaps)[number] | null>(
    (max, current) => (max == null || current.bytes > max.bytes ? current : max),
    null,
  );
  const expectedLimitBytes = heap
    ? parseMemoryEnv(minecraftMemoryLimit(`${Math.ceil(heap.bytes / BYTES_PER_MIB)}M`))
    : null;
  const headroomBytes =
    heap && resources.memoryLimitBytes != null
      ? Math.max(0, resources.memoryLimitBytes - heap.bytes)
      : null;

  return {
    minecraftHeapBytes: heap?.bytes ?? null,
    minecraftHeapSource: heap?.key ?? null,
    minecraftHeapValue: heap?.raw ?? null,
    containerLimitBytes: resources.memoryLimitBytes,
    expectedContainerLimitBytes: expectedLimitBytes,
    containerUsageBytes: resources.memoryUsageBytes,
    headroomBytes,
  };
}

function formatGiB(bytes: number): string {
  return `${(bytes / 2 ** 30).toFixed(1)}G`;
}

function formatMiB(bytes: number): string {
  return `${Math.round(bytes / 2 ** 20)}M`;
}

type RconExec = (command: string) => Promise<string>;

export type PerformanceDeps = {
  exec: RconExec;
  containerName: string;
  // One inspect serves health, uptime, and the container env (itzg tuning
  // keys) — they all come off the same payload, so they're read together
  // rather than via two separate Docker calls.
  inspect: (name: string) => Promise<{
    startedAt: string | null;
    health: ServerPerformance["containerHealth"];
    env: Record<string, string>;
  }>;
  stats: (name: string) => Promise<ContainerResources>;
  pingMinecraft: () => Promise<boolean>;
  isPaused?: () => boolean;
};

const CACHE_TTL_MS = 5_000;
let cached: { value: ServerPerformance; expiresAt: number } | null = null;
let inflight: Promise<ServerPerformance> | null = null;

// Samples performance + health: tick rate / MSPT over RCON, container
// memory + uptime + health over the Docker socket, a Minecraft ping for
// reachability, and the env-derived optimization tips. The no-arg form
// is cached + in-flight-deduped so concurrent dashboard polls collapse
// onto one sample. Passing explicit `deps` (only tests do) bypasses the
// cache.
export async function getServerPerformance(
  deps?: PerformanceDeps,
): Promise<ServerPerformance> {
  if (deps) return computeServerPerformance(deps);

  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.value;
  if (inflight) return inflight;

  inflight = computeServerPerformance(realDeps()).finally(() => {
    inflight = null;
  });
  const value = await inflight;
  cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}

function realDeps(): PerformanceDeps {
  const containerName = process.env.MINECRAFT_CONTAINER ?? "minecraft";
  const docker = createDockerClient();
  return {
    exec: rconExecOrUnavailable,
    containerName,
    async inspect(name) {
      // Single inspect, three derived facts: health + uptime come off
      // `State`, env off `Config`. Previously this was two inspect round
      // trips (one parsed, one raw) for the same payload.
      const raw = await docker.inspectRaw(name);
      const parsed = parseInspect(raw);
      return {
        startedAt: parsed.startedAt,
        health: parsed.health,
        env: envArrayToRecord(raw.Config?.Env),
      };
    },
    async stats(name) {
      return docker.stats(name);
    },
    async pingMinecraft() {
      const status = await queryMinecraftStatus();
      return status.status === "online";
    },
    isPaused: isSmartSleepActive,
  };
}

function envArrayToRecord(env: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of env ?? []) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    out[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return out;
}

const EMPTY_RESOURCES: ContainerResources = {
  memoryUsageBytes: null,
  memoryLimitBytes: null,
  cpuPercent: null,
  cpuTotalUsage: null,
  systemCpuUsage: null,
  onlineCpus: null,
  networkRxBytes: null,
  networkTxBytes: null,
};

const EMPTY_MEMORY_BUDGET: MemoryBudget = {
  minecraftHeapBytes: null,
  minecraftHeapSource: null,
  minecraftHeapValue: null,
  containerLimitBytes: null,
  expectedContainerLimitBytes: null,
  containerUsageBytes: null,
  headroomBytes: null,
};

async function computeServerPerformance(
  deps: PerformanceDeps,
): Promise<ServerPerformance> {
  const checkedAt = new Date().toISOString();
  const sleeping = deps.isPaused?.() ?? false;

  let tps: ServerTps | null = null;
  let mspt: ServerMspt | null = null;
  let rconAvailable = false;
  if (!sleeping) {
    try {
      tps = parseTps(await deps.exec("tps"));
      mspt = parseMspt(await deps.exec("mspt"));
      rconAvailable = true;
    } catch {
      rconAvailable = false;
    }
  }

  let resources = EMPTY_RESOURCES;
  let uptimeSeconds: number | null = null;
  let containerHealth: ServerPerformance["containerHealth"] = null;
  let containerEnv: Record<string, string> = {};
  let dockerAvailable = false;
  try {
    const [info, stats] = await Promise.all([
      deps.inspect(deps.containerName),
      deps.stats(deps.containerName),
    ]);
    resources = stats;
    containerHealth = info.health;
    containerEnv = info.env;
    if (info.startedAt) {
      const started = Date.parse(info.startedAt);
      if (Number.isFinite(started)) {
        uptimeSeconds = Math.max(0, Math.round((Date.now() - started) / 1000));
      }
    }
    dockerAvailable = true;
  } catch {
    dockerAvailable = false;
  }

  let minecraftReachable = sleeping;
  if (!sleeping) {
    try {
      minecraftReachable = await deps.pingMinecraft();
    } catch {
      minecraftReachable = false;
    }
  }

  const tips = buildOptimizationTips({ containerEnv, tps, mspt, resources });
  const memoryBudget = dockerAvailable
    ? buildMemoryBudget(containerEnv, resources)
    : EMPTY_MEMORY_BUDGET;

  return {
    checkedAt,
    rconAvailable,
    dockerAvailable,
    minecraftReachable,
    sleeping,
    tps,
    mspt,
    resources,
    memoryBudget,
    uptimeSeconds,
    containerHealth,
    tips,
    error: null,
  };
}

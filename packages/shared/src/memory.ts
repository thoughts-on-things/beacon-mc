// Memory sizing for beacon container limits.
//
// Why this exists: the Minecraft JVM heap can grow to MEMORY (it starts at
// INIT_MEMORY and returns unused heap when idle) while the native Vantage renderer can briefly consume a
// substantial working set. These helpers turn configured budgets into
// container limits with enough headroom for sibling processes.

import { MINECRAFT_HEAP_ENV_KEYS } from "./server-settings-catalog.js";

// Default working-set budget for the Vantage renderer. 1G covers typical worlds at the
// default single render thread; very large worlds (or more render threads on a
// box with spare cores) may need it raised (set MAP_RENDER_MEMORY), which
// also widens ADMIN_RPC_MEMORY_LIMIT.
export const DEFAULT_MAP_RENDER_MEMORY = "1G";

// The web dashboard is a low-traffic Next.js standalone server; 512m is ample
// and OOM-safe. Overridable via WEB_MEMORY_LIMIT.
export const DEFAULT_WEB_MEMORY_LIMIT = "512m";

// Fallback heap when MC_MEMORY is unset/garbage. Matches the .env default the
// CLI writes on init.
const DEFAULT_MC_HEAP_MIB = 4096;

// Rough headroom for the ingress proxy (tailscale or caddy) when estimating a
// whole beacon's footprint.
const INGRESS_OVERHEAD_MIB = 256;

const FACTOR_MIB: Record<string, number> = {
  "": 1 / (1024 * 1024), // bare number = bytes (Docker/JVM convention)
  k: 1 / 1024,
  m: 1,
  g: 1024,
  t: 1024 * 1024,
};

/**
 * Parse a JVM/Docker memory string ("4G", "4096M", "512m", "2g", "1073741824")
 * to MiB. Returns null on anything unparseable so callers can fall back.
 */
export function parseMemToMiB(value: string): number | null {
  const match = value.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const factor = FACTOR_MIB[match[2] ?? ""];
  if (factor === undefined) return null;
  return amount * factor;
}

/** Format a MiB count as a `<int>m` string valid for both `mem_limit` and `-Xmx`. */
export function formatMiB(mib: number): string {
  return `${Math.max(1, Math.ceil(mib))}m`;
}

/**
 * Container memory limit for the Minecraft JVM: heap + off-heap headroom.
 * Paper's off-heap (direct buffers, metaspace, plugin native memory) runs
 * 1-2GB on real servers, so we clear `heap + max(2G, heap/2)`. This is a floor,
 * not generous margin; heavy-plugin servers may need MC_MEMORY_LIMIT raised.
 */
export function minecraftMemoryLimit(heap: string): string {
  const heapMiB = parseMemToMiB(heap) ?? DEFAULT_MC_HEAP_MIB;
  const headroom = Math.max(2048, heapMiB * 0.5);
  return formatMiB(heapMiB + headroom);
}

/**
 * Effective Minecraft heap for container-limit sizing. itzg's `MEMORY` sets
 * both Xms/Xmx, while `INIT_MEMORY` and `MAX_MEMORY` can override either side.
 * Size the cgroup for the largest declared heap so Xms pre-touch and Xmx growth
 * both fit.
 */
export function minecraftHeapForLimit(env: ReadonlyMap<string, string>): string {
  const maxMiB = MINECRAFT_HEAP_ENV_KEYS.reduce<number | null>((max, key) => {
    const value = env.get(key)?.trim() || (key === "MEMORY" ? "4G" : "");
    if (!value) return max;
    const mib = parseMemToMiB(value);
    if (mib == null) return max;
    return max == null ? mib : Math.max(max, mib);
  }, null);
  return formatMiB(maxMiB ?? DEFAULT_MC_HEAP_MIB);
}

/**
 * Container memory limit for admin-rpc: the Vantage working-set budget plus
 * 1G for Node and native overhead.
 */
export function adminRpcMemoryLimit(renderHeap: string): string {
  const heapMiB = parseMemToMiB(renderHeap) ?? 1024;
  return formatMiB(heapMiB + 1024);
}

/**
 * Upper bound on RAM (MiB) a single beacon's stack can occupy with the
 * configured limits: minecraft + admin-rpc + web + ingress overhead.
 */
export function beaconFootprintMiB(env: ReadonlyMap<string, string>): number {
  const mc = parseMemToMiB(minecraftMemoryLimit(env.get("MC_MEMORY")?.trim() || "4G")) ?? 0;
  const renderHeap = env.get("MAP_RENDER_MEMORY")?.trim() || DEFAULT_MAP_RENDER_MEMORY;
  const admin = parseMemToMiB(adminRpcMemoryLimit(renderHeap)) ?? 0;
  const web = parseMemToMiB(env.get("WEB_MEMORY_LIMIT")?.trim() || DEFAULT_WEB_MEMORY_LIMIT) ?? 0;
  return mc + admin + web + INGRESS_OVERHEAD_MIB;
}

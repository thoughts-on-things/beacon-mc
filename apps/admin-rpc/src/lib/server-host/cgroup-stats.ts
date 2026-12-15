// Resource usage of the container admin-rpc runs in, read from cgroup v2 and
// /proc, in the same shape the Docker host reads from the stats API. On the
// process host the server shares this container with web and admin-rpc, so the
// numbers cover the whole instance: what the platform bills and limits.

import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";

import type { ContainerResources } from "@beacon/shared/server-performance";

export type ProcFs = (path: string) => Promise<string>;

const readText: ProcFs = (path) => readFile(path, "utf8");

// USER_HZ: /proc/stat counts in 1/100 s on every Linux platform Node runs on.
const JIFFY_NS = 10_000_000;

export async function readContainerResources(read: ProcFs = readText): Promise<ContainerResources> {
  const [memory, memoryStat, max, cpuStat, procStat, netDev] = await Promise.all([
    read("/sys/fs/cgroup/memory.current").catch(() => null),
    read("/sys/fs/cgroup/memory.stat").catch(() => null),
    read("/sys/fs/cgroup/memory.max").catch(() => null),
    read("/sys/fs/cgroup/cpu.stat").catch(() => null),
    read("/proc/stat").catch(() => null),
    read("/proc/net/dev").catch(() => null),
  ]);
  const usageUsec = cpuStat ? statField(cpuStat, "usage_usec") : null;
  const net = netDev ? sumNetDev(netDev) : null;
  // Like `docker stats`: page cache the kernel can reclaim isn't usage.
  const current = memory ? numberOrNull(memory) : null;
  const inactiveFile = memoryStat ? (statField(memoryStat, "inactive_file") ?? 0) : 0;
  return {
    memoryUsageBytes: current === null ? null : Math.max(0, current - inactiveFile),
    // "max" means no limit.
    memoryLimitBytes: max ? numberOrNull(max) : null,
    cpuPercent: null,
    cpuTotalUsage: usageUsec === null ? null : usageUsec * 1_000,
    systemCpuUsage: procStat ? systemCpuNs(procStat) : null,
    // Match the aggregate CPU clock above, even inside a CPU-limited
    // cgroup. Using the quota here would undercount usage on large hosts.
    onlineCpus: procStat?.match(/^cpu\d+ /gm)?.length ?? availableParallelism(),
    networkRxBytes: net?.rx ?? null,
    networkTxBytes: net?.tx ?? null,
  };
}

function numberOrNull(text: string): number | null {
  const value = Number(text.trim());
  return Number.isFinite(value) ? value : null;
}

function statField(text: string, key: string): number | null {
  for (const line of text.split("\n")) {
    const [name, value] = line.trim().split(/\s+/);
    if (name === key) return numberOrNull(value ?? "");
  }
  return null;
}

// The aggregate `cpu` line of /proc/stat, in nanoseconds: what Docker reports
// as system_cpu_usage.
function systemCpuNs(text: string): number | null {
  const line = text.split("\n").find((l) => l.startsWith("cpu "));
  if (!line) return null;
  const total = line
    .trim()
    .split(/\s+/)
    .slice(1, 9)
    .reduce((sum, field) => sum + (Number(field) || 0), 0);
  return total * JIFFY_NS;
}

// Every interface but loopback, like Docker sums a container's interfaces.
function sumNetDev(text: string): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  for (const line of text.split("\n").slice(2)) {
    const [name, rest] = line.split(":");
    if (!name || !rest || name.trim() === "lo") continue;
    const fields = rest.trim().split(/\s+/).map(Number);
    rx += fields[0] || 0;
    tx += fields[8] || 0;
  }
  return { rx, tx };
}

// Host resource gates for the self-upgrade path.
//
// An upgrade pulls images (dockerd decompresses layers on the host, outside
// any cgroup) and recreates containers while the Minecraft JVM keeps its
// fully-committed Xms=Xmx heap. On a typical no-swap VPS that is already near
// its commit ceiling, starting that work is how hosts end up in the OOM
// killer / reclaim livelock ("frozen VPS, hard reboot"). These helpers let
// the upgrade REFUSE up front — before anything is mutated — when free
// memory or disk is below a floor. A clear error in the UI always beats a
// coin-flip host freeze.
//
// Used by the CLI (helper + host `beacon upgrade`) and by admin-rpc's
// `system.applyUpgrade` pre-spawn check. Both run on Linux when hosting
// (containers / a Linux VPS); on other platforms the readings come back null
// and the gate passes — local dev modes shouldn't be blocked by a probe we
// can't take.

import { readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";

/** Default floor for free host memory before an upgrade may start. */
export const DEFAULT_MIN_FREE_MEM_MIB = 1024;
/** Default floor for free disk on the docker-volume filesystem. */
export const DEFAULT_MIN_FREE_DISK_MIB = 4096;

/** Env overrides, in MiB. `0` disables the corresponding gate. */
export const MIN_FREE_MEM_ENV = "BEACON_UPGRADE_MIN_FREE_MEM_MIB";
export const MIN_FREE_DISK_ENV = "BEACON_UPGRADE_MIN_FREE_DISK_MIB";

export type ResourceReading = {
  /** MemAvailable from /proc/meminfo; null when unreadable (non-Linux). */
  memAvailableMiB: number | null;
  /** Free space on the filesystem backing `diskPath`; null when unreadable. */
  diskFreeMiB: number | null;
};

export type ResourceGate = {
  ok: boolean;
  /** Operator-facing reasons, one per failed floor. Empty when ok. */
  failures: string[];
  reading: ResourceReading;
};

/**
 * Parse `MemAvailable` (kernel ≥3.14, present everywhere Beacon hosts run)
 * out of /proc/meminfo content. Returns MiB, or null when absent.
 */
export function parseMemAvailableMiB(meminfo: string): number | null {
  const match = meminfo.match(/^MemAvailable:\s+(\d+)\s*kB/m);
  if (!match) return null;
  const kib = Number(match[1]);
  if (!Number.isFinite(kib) || kib < 0) return null;
  return kib / 1024;
}

/**
 * MemAvailable on this host in MiB. Containers see the HOST's /proc/meminfo
 * (procfs is not namespaced for memory totals), which is exactly what we
 * want: the gate protects the host, not the container.
 */
export function readMemAvailableMiB(): number | null {
  try {
    return parseMemAvailableMiB(readFileSync("/proc/meminfo", "utf8"));
  } catch {
    return null;
  }
}

/**
 * Free MiB on the filesystem containing `path`. Callers pass a path that
 * lives on the same filesystem as the docker image store — the web-data
 * volume (`/data`) inside containers (docker volumes live under
 * /var/lib/docker), or the project dir on the host.
 */
export async function readDiskFreeMiB(path: string): Promise<number | null> {
  try {
    const stats = await statfs(path);
    return (stats.bavail * stats.bsize) / (1024 * 1024);
  } catch {
    return null;
  }
}

export type ResourceFloors = {
  minFreeMemMiB: number;
  minFreeDiskMiB: number;
};

/** Floors from the environment, falling back to the defaults. 0 disables. */
export function resourceFloorsFromEnv(
  env: Partial<Record<string, string>> = process.env,
): ResourceFloors {
  return {
    minFreeMemMiB: floorFromEnv(env[MIN_FREE_MEM_ENV], DEFAULT_MIN_FREE_MEM_MIB),
    minFreeDiskMiB: floorFromEnv(env[MIN_FREE_DISK_ENV], DEFAULT_MIN_FREE_DISK_MIB),
  };
}

function floorFromEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value?.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

/**
 * Pure gate evaluation. A null reading passes its floor — refusing because we
 * could not measure would strand platforms without /proc, and the gate's job
 * is to catch the measurable-and-clearly-bad case.
 */
export function evaluateResourceGate(
  reading: ResourceReading,
  floors: ResourceFloors,
): ResourceGate {
  const failures: string[] = [];
  if (
    floors.minFreeMemMiB > 0 &&
    reading.memAvailableMiB != null &&
    reading.memAvailableMiB < floors.minFreeMemMiB
  ) {
    failures.push(
      `Host has ~${Math.round(reading.memAvailableMiB)} MiB of memory available; ` +
        `upgrading needs at least ${floors.minFreeMemMiB} MiB free so image pulls and ` +
        `service restarts can't trigger the OOM killer. Stop or shrink other workloads ` +
        `(or lower MC_MEMORY), then retry. Override with ${MIN_FREE_MEM_ENV}.`,
    );
  }
  if (
    floors.minFreeDiskMiB > 0 &&
    reading.diskFreeMiB != null &&
    reading.diskFreeMiB < floors.minFreeDiskMiB
  ) {
    failures.push(
      `Host has ~${Math.round(reading.diskFreeMiB)} MiB of disk free; upgrading needs at ` +
        `least ${floors.minFreeDiskMiB} MiB for the new images. Free disk space ` +
        `(e.g. \`docker image prune -a\`), then retry. Override with ${MIN_FREE_DISK_ENV}.`,
    );
  }
  return { ok: failures.length === 0, failures, reading };
}

/**
 * Measure + evaluate in one call. `diskPath` should sit on the filesystem
 * that will absorb the image pull (see {@link readDiskFreeMiB}).
 */
export async function checkUpgradeResources(
  diskPath: string,
  env: Partial<Record<string, string>> = process.env,
): Promise<ResourceGate> {
  const reading: ResourceReading = {
    memAvailableMiB: readMemAvailableMiB(),
    diskFreeMiB: await readDiskFreeMiB(diskPath),
  };
  return evaluateResourceGate(reading, resourceFloorsFromEnv(env));
}

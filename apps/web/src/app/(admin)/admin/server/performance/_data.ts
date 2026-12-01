import "server-only";
import type { ServerPerformance } from "@beacon/shared/server-performance";
import type { ServerMetrics } from "@beacon/shared/server-metrics";
import type { VerbOutput } from "@beacon/shared/rpc";
import { rpc, RpcError } from "@/lib/rpc";
import { listRecentOperations, type Operation } from "@/lib/operations";

// One parallel fetch for everything the performance console renders on first
// paint. Each privileged source is wrapped independently so a single
// unreachable backend degrades that panel to an honest "unavailable" state
// instead of failing the whole page. After hydration the client advances the
// live series itself via /api/admin/performance/series.

export type SnapshotList = Awaited<ReturnType<typeof loadSnapshots>>;
export type DiskUsage = Awaited<ReturnType<typeof loadDisk>>;
export type SparkStatus = VerbOutput<"spark.get">;
export type SparkProfileResult = VerbOutput<"spark.profile">;

export type PerformanceConsoleData = {
  performance: ServerPerformance | null;
  metrics: ServerMetrics | null;
  snapshots: SnapshotList;
  disk: DiskUsage;
  operations: Operation[];
  spark: SparkStatus | null;
  generatedAt: number;
};

export async function loadPerformanceConsole(
  userId: string,
): Promise<PerformanceConsoleData> {
  const [performance, metrics, snapshots, disk, operations, spark] =
    await Promise.all([
      loadPerformance(userId),
      loadMetrics(userId),
      loadSnapshots(userId),
      loadDisk(userId),
      loadOperations(),
      loadSpark(userId),
    ]);
  return {
    performance,
    metrics,
    snapshots,
    disk,
    operations,
    spark,
    generatedAt: Date.now(),
  };
}

function ctx(userId: string) {
  return { userId, requestId: crypto.randomUUID() };
}

function warn(verb: string, err: unknown): void {
  const msg = err instanceof RpcError ? err.message : String(err);
  console.warn(`[admin] ${verb} failed:`, msg);
}

async function loadPerformance(
  userId: string,
): Promise<ServerPerformance | null> {
  try {
    return await rpc.call("system.performance", {}, ctx(userId));
  } catch (err) {
    warn("system.performance", err);
    return null;
  }
}

async function loadMetrics(userId: string): Promise<ServerMetrics | null> {
  try {
    return await rpc.call("system.metrics", { range: "live" }, ctx(userId));
  } catch (err) {
    warn("system.metrics", err);
    return null;
  }
}

async function loadSnapshots(userId: string) {
  try {
    return await rpc.call("snapshot.list", {}, ctx(userId));
  } catch (err) {
    warn("snapshot.list", err);
    return null;
  }
}

async function loadDisk(userId: string) {
  try {
    return await rpc.call("system.diskUsage", {}, ctx(userId));
  } catch (err) {
    warn("system.diskUsage", err);
    return null;
  }
}

async function loadSpark(userId: string): Promise<SparkStatus | null> {
  try {
    return await rpc.call("spark.get", {}, ctx(userId));
  } catch (err) {
    warn("spark.get", err);
    return null;
  }
}

// Recent operations are the real, audited "incidents & events" feed: restarts,
// backups, mod applies, loader/world switches, and any that failed. Read
// straight from the shared sqlite (web has read access) — no RPC needed.
async function loadOperations(): Promise<Operation[]> {
  try {
    return listRecentOperations({ limit: 12 });
  } catch (err) {
    warn("listRecentOperations", err);
    return [];
  }
}

// Performance + health telemetry for the admin `/admin/performance`
// surface. Sampled from the Minecraft server's console (tick health) and
// the Docker socket (container resources). Mirrors `server-pulse`: each
// metric is independently nullable so a partial read still yields a
// typed result, and three `*Available` flags say which source answered.

/** Ticks/sec averaged over the last 1 / 5 / 15 minutes. 20 is healthy. */
export type ServerTps = {
  m1: number;
  m5: number;
  m15: number;
};

/** Milliseconds per tick over the most recent window. Under 50 keeps the
 *  server at a full 20 TPS; above 50 the server is falling behind. */
export type ServerMspt = {
  avg: number;
  min: number;
  max: number;
};

export type ContainerResources = {
  /** Resident memory used by the container, bytes. */
  memoryUsageBytes: number | null;
  /** Memory limit the container runs under, bytes. null = unbounded. */
  memoryLimitBytes: number | null;
  /** Best-effort CPU utilization (percent, may exceed 100 across cores).
   *  Derived from Docker's one-shot `precpu_stats` — fine for a point-in-time
   *  snapshot, but unreliable as a streamed series. A sampler should instead
   *  diff `cpuTotalUsage`/`systemCpuUsage` between two reads. null when the
   *  single stats read had no prior sample to diff. */
  cpuPercent: number | null;
  /** Cumulative container CPU time (ns) and total system CPU time (ns) from
   *  Docker stats, plus the online CPU count. A sampler reading at a fixed
   *  cadence derives an accurate utilisation from the delta between two reads,
   *  sidestepping the unreliable one-shot `precpu_stats`. */
  cpuTotalUsage: number | null;
  systemCpuUsage: number | null;
  onlineCpus: number | null;
  /** Cumulative bytes received by the container across all interfaces, as
   *  reported by Docker stats. A monotonic counter (resets on container
   *  restart): callers derive a throughput rate from the delta between two
   *  reads. null when the stats payload carried no `networks` block. */
  networkRxBytes: number | null;
  /** Cumulative bytes transmitted by the container across all interfaces. */
  networkTxBytes: number | null;
};

export type OptimizationSeverity = "critical" | "warning" | "suggestion";

/** One actionable recommendation derived from the server's own config
 *  and the live sample. `id` is a stable React key. */
export type OptimizationTip = {
  id: string;
  severity: OptimizationSeverity;
  title: string;
  detail: string;
};

export type MemoryBudget = {
  /** Largest configured Minecraft JVM heap, bytes. */
  minecraftHeapBytes: number | null;
  /** Env key that supplied the largest heap value. */
  minecraftHeapSource: string | null;
  /** Raw env value from `minecraftHeapSource`. */
  minecraftHeapValue: string | null;
  /** Actual Docker memory cap for the Minecraft container, bytes. */
  containerLimitBytes: number | null;
  /** Beacon's expected Docker cap from the configured heap rule, bytes. */
  expectedContainerLimitBytes: number | null;
  /** Current Docker working set for the whole Minecraft container, bytes. */
  containerUsageBytes: number | null;
  /** Reserved non-heap/process headroom inside the actual Docker cap, bytes. */
  headroomBytes: number | null;
};

export type ContainerHealthState =
  | "starting"
  | "healthy"
  | "unhealthy"
  | "none";

export type ServerPerformance = {
  /** ISO timestamp this sample was taken. */
  checkedAt: string;
  /** The game console answered: `tps` / `mspt` are null when false. */
  consoleAvailable: boolean;
  /** Docker socket answered: `resources` / `uptimeSeconds` /
   *  `containerHealth` are null when false. */
  dockerAvailable: boolean;
  /** Minecraft server-list ping answered. */
  minecraftReachable: boolean;
  /** Java is intentionally suspended by cross-version smart sleep. */
  sleeping: boolean;
  tps: ServerTps | null;
  mspt: ServerMspt | null;
  resources: ContainerResources;
  /** Live memory budget split: JVM heap vs Docker cap and reserved headroom. */
  memoryBudget: MemoryBudget;
  /** Seconds the Minecraft container has been running, or null. */
  uptimeSeconds: number | null;
  containerHealth: ContainerHealthState | null;
  /** Recommendations, most severe first. Empty when nothing is flagged. */
  tips: OptimizationTip[];
  /** Set when the sample failed wholesale; individual nulls otherwise. */
  error: string | null;
};

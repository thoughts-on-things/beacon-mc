// Thin docker control surface used by the operations runtime. We talk
// to the host docker daemon directly over its unix socket (no dep on
// dockerode): admin-rpc only needs `inspect`, `restart`, and `logs
// --tail` for now. Behind an interface so unit tests inject fakes.
//
// docker.sock is bind-mounted into admin-rpc as the privilege boundary;
// `web` never sees it. If the socket isn't reachable (dev outside
// compose), every call rejects with `DockerUnavailableError` so callers
// can degrade cleanly.

import { sleep } from "@beacon/shared/util";
import { parseImageRef } from "@beacon/shared/java-runtime";

import http from "node:http";
import { existsSync } from "node:fs";
import type { ContainerResources } from "@beacon/shared/server-performance";

export type ContainerHealth = "starting" | "healthy" | "unhealthy" | "none";

export type ContainerInspect = {
  id: string;
  name: string;
  status: string;
  state: string;
  running: boolean;
  startedAt: string | null;
  health: ContainerHealth;
  exitCode: number | null;
  image: string;
};

// Full inspect payload, retained verbatim. We pass HostConfig +
// NetworkingConfig + Config back to docker create when recreating, so
// volumes/ports/healthcheck/restart policy survive the swap without us
// reconstructing them from compose state.
export type ContainerRawInspect = {
  Id: string;
  Name: string;
  Image: string;
  State?: {
    Status?: string;
    Running?: boolean;
    StartedAt?: string;
    ExitCode?: number;
    Health?: { Status?: string };
  };
  Config: {
    Image?: string;
    Env?: string[];
    Cmd?: string[] | null;
    Entrypoint?: string[] | null;
    Healthcheck?: unknown;
    Labels?: Record<string, string>;
    [k: string]: unknown;
  };
  HostConfig: Record<string, unknown>;
  NetworkSettings?: {
    Networks?: Record<string, { Aliases?: string[] | null; [k: string]: unknown }>;
  };
};

class DockerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DockerUnavailableError";
  }
}

class DockerNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DockerNotFoundError";
  }
}

// Name-based (not instanceof) so test fakes can throw a plain Error with the
// matching name. The recreate handler uses this to tell "the container is
// gone — materialize it from the stored profile" apart from real failures.
export function isDockerNotFoundError(err: unknown): boolean {
  return err instanceof Error && err.name === "DockerNotFoundError";
}

// One row of `GET /containers/json` (docker ps), parsed down to what the
// fleet/upgrade views need.
export type ContainerSummary = {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  labels: Record<string, string>;
};

export interface DockerClient {
  inspect(containerName: string): Promise<ContainerInspect>;
  inspectRaw(containerName: string): Promise<ContainerRawInspect>;
  // `docker ps` over the socket. `labelFilters` are docker label filters
  // (e.g. `com.docker.compose.service=admin-rpc`); `all` includes stopped
  // containers.
  listContainers(options?: {
    all?: boolean;
    labelFilters?: string[];
  }): Promise<ContainerSummary[]>;
  restart(containerName: string, options?: { timeoutSec?: number }): Promise<void>;
  stop(containerName: string, options?: { timeoutSec?: number }): Promise<void>;
  start(containerName: string): Promise<void>;
  // Removes a stopped container. `force: true` removes a running one
  // (we always stop first; force is the safety net for stuck containers).
  remove(containerName: string, options?: { force?: boolean }): Promise<void>;
  // Renames a container. Used when recreating in place: we rename the old
  // out of the way, then create the new under the canonical name so
  // there's no window where the name doesn't resolve.
  rename(containerName: string, newName: string): Promise<void>;
  // Creates a container under `name` from a raw create payload. The
  // payload is docker's Containers.Create body verbatim (Config +
  // HostConfig + NetworkingConfig). Returns the new container ID.
  create(name: string, payload: Record<string, unknown>): Promise<string>;
  // True when the image is already present in the local daemon's store. The
  // recreate flow uses this to decide whether it must pull before create
  // (docker create does NOT auto-pull; a missing image 404s).
  imageExists(image: string): Promise<boolean>;
  // Pulls an image into the local store. The daemon streams progress as NDJSON
  // and returns 200 even when the pull fails (the error arrives as a line
  // inside the stream), so this consumes the whole stream, scans for an error
  // line, and rejects on one. Uses its own long timeout: pulls take far longer
  // than the 30s control-plane default.
  pull(
    image: string,
    options?: { timeoutMs?: number; auth?: RegistryAuth },
  ): Promise<void>;
  // Reads container stdout/stderr. By default returns the last `lines` (50)
  // without timestamps — the tail used for boot-failure diagnostics. Pass
  // `sinceUnixSec` to slice by wall-clock instead (every line in the window,
  // no `lines` cap), and `timestamps` to prefix each line with its RFC3339
  // time — the boot-log streamer uses both to forward only new lines.
  tailLogs(
    containerName: string,
    options?: { lines?: number; sinceUnixSec?: number; timestamps?: boolean },
  ): Promise<string>;
  // One-shot resource snapshot (`stats?stream=false`): container memory
  // usage/limit plus best-effort CPU%. A single read has no prior CPU
  // sample to diff against, so `cpuPercent` is often null: callers
  // treat memory as the reliable signal.
  stats(containerName: string): Promise<ContainerResources>;
  // Polls inspect until health flips to `healthy`, the container exits,
  // or the deadline is hit. Resolves with the final state. The caller
  // decides whether `unhealthy` / `exited` is a failure: this method
  // does not throw on bad health, only on transport errors — or, when an
  // opt-in `fatalLogScan` is supplied, on a known-fatal boot signature it
  // matches in the live log tail (see the option below).
  waitForHealthy(
    containerName: string,
    options: {
      timeoutMs: number;
      pollIntervalMs?: number;
      signal?: AbortSignal;
      // Called with a fresh log tail on each not-yet-healthy poll. Return a
      // reason string to abort the wait immediately (throwing that reason)
      // instead of waiting out the whole timeout while a misconfigured server
      // crash-loops; return null to keep waiting. Lets the recreate path act
      // on a fatal boot error (e.g. wrong JRE) in seconds, not minutes.
      fatalLogScan?: (logTail: string) => string | null;
    },
  ): Promise<ContainerInspect>;
  // Polls inspect until the container reports `exited`, or the deadline
  // is hit. Returns the final state so the caller can read exitCode.
  waitForStopped(
    containerName: string,
    options: { timeoutMs: number; pollIntervalMs?: number; signal?: AbortSignal },
  ): Promise<ContainerInspect>;
}

const DEFAULT_SOCKET = "/var/run/docker.sock";
const DEFAULT_TIMEOUT_MS = 30_000;
// Image pulls stream for as long as the layers take; this is a socket
// inactivity timeout (reset on each progress chunk), not a total deadline.
const DEFAULT_PULL_TIMEOUT_MS = 600_000;

// Docker Engine API X-Registry-Auth payload.
export type RegistryAuth = {
  username: string;
  password: string;
  serveraddress: string;
};

function encodeRegistryAuth(auth: RegistryAuth): string {
  return Buffer.from(JSON.stringify(auth)).toString("base64url");
}

export type DockerClientOptions = {
  socketPath?: string;
  timeoutMs?: number;
};

export function createDockerClient(
  options: DockerClientOptions = {},
): DockerClient {
  const socketPath = options.socketPath ?? DEFAULT_SOCKET;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new SocketDockerClient(socketPath, timeoutMs);
}

class SocketDockerClient implements DockerClient {
  constructor(
    private readonly socketPath: string,
    private readonly timeoutMs: number,
  ) {}

  async inspect(containerName: string): Promise<ContainerInspect> {
    const json = await this.requestJson(
      "GET",
      `/containers/${encodeURIComponent(containerName)}/json`,
    );
    return parseInspect(json as InspectPayload);
  }

  async inspectRaw(containerName: string): Promise<ContainerRawInspect> {
    const json = await this.requestJson(
      "GET",
      `/containers/${encodeURIComponent(containerName)}/json`,
    );
    return json as ContainerRawInspect;
  }

  async listContainers(
    options: { all?: boolean; labelFilters?: string[] } = {},
  ): Promise<ContainerSummary[]> {
    const params = new URLSearchParams();
    if (options.all) params.set("all", "true");
    if (options.labelFilters?.length) {
      params.set("filters", JSON.stringify({ label: options.labelFilters }));
    }
    const qs = params.toString();
    const json = await this.requestJson(
      "GET",
      `/containers/json${qs ? `?${qs}` : ""}`,
    );
    return (Array.isArray(json) ? json : []).map((item) =>
      parseContainerSummary(item as ContainerListPayload),
    );
  }

  async remove(
    containerName: string,
    options: { force?: boolean } = {},
  ): Promise<void> {
    const qs = options.force ? "?force=true" : "";
    // 204 = removed; 404 = already gone (idempotent, treat as success).
    await this.request(
      "DELETE",
      `/containers/${encodeURIComponent(containerName)}${qs}`,
      { expectStatuses: [204, 404] },
    );
  }

  async rename(containerName: string, newName: string): Promise<void> {
    const qs = `?name=${encodeURIComponent(newName)}`;
    await this.request(
      "POST",
      `/containers/${encodeURIComponent(containerName)}/rename${qs}`,
      { expectStatuses: [204] },
    );
  }

  async create(
    name: string,
    payload: Record<string, unknown>,
  ): Promise<string> {
    const body = JSON.stringify(payload);
    const buf = await this.request(
      "POST",
      `/containers/create?name=${encodeURIComponent(name)}`,
      { expectStatuses: [201], body, contentType: "application/json" },
    );
    const parsed = JSON.parse((buf as Buffer).toString("utf8")) as {
      Id?: string;
      Warnings?: string[] | null;
    };
    if (!parsed.Id) {
      throw new Error(`container create returned no Id: ${buf.toString("utf8").slice(0, 200)}`);
    }
    return parsed.Id;
  }

  async imageExists(image: string): Promise<boolean> {
    try {
      await this.request(
        "GET",
        `/images/${encodeURIComponent(image)}/json`,
        { expectStatuses: [200] },
      );
      return true;
    } catch (err) {
      if (err instanceof DockerNotFoundError) return false;
      throw err;
    }
  }

  // POST /images/create streams NDJSON progress and returns 200 even on
  // failure: the real error is a `{"error": "..."}` line inside the body. So
  // we read the whole stream, then scan for an error line. Has its own long
  // inactivity timeout — the shared `request()` 30s would kill a real pull
  // mid-download. Callers still confirm with `imageExists` after, since a
  // truncated success line is possible.
  pull(
    image: string,
    options: { timeoutMs?: number; auth?: RegistryAuth } = {},
  ): Promise<void> {
    const ref = parseImageRef(image);
    if (!ref) {
      return Promise.reject(new Error(`invalid image reference: ${image}`));
    }
    const timeout = options.timeoutMs ?? DEFAULT_PULL_TIMEOUT_MS;
    const path =
      `/images/create?fromImage=${encodeURIComponent(ref.name)}` +
      `&tag=${encodeURIComponent(ref.tag)}`;
    // The Engine API does not read ~/.docker/config.json; private registries
    // need per-request creds via X-Registry-Auth.
    const headers: Record<string, string> = { Host: "localhost" };
    if (options.auth) headers["X-Registry-Auth"] = encodeRegistryAuth(options.auth);
    return new Promise<void>((resolve, reject) => {
      if (!existsSync(this.socketPath)) {
        reject(
          new DockerUnavailableError(
            `docker socket not found at ${this.socketPath}`,
          ),
        );
        return;
      }
      const req = http.request(
        {
          socketPath: this.socketPath,
          method: "POST",
          path,
          headers,
          timeout,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c as Buffer));
          res.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            const status = res.statusCode ?? 0;
            if (status !== 200) {
              reject(
                new Error(`pull ${image} → ${status}: ${body.slice(0, 500)}`),
              );
              return;
            }
            const streamError = findPullStreamError(body);
            if (streamError) {
              reject(new Error(`pull ${image} failed: ${streamError}`));
              return;
            }
            resolve();
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new Error(`docker pull timed out: ${image}`));
      });
      req.on("error", (err) => {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          reject(
            new DockerUnavailableError(
              `docker socket not found at ${this.socketPath}`,
            ),
          );
          return;
        }
        if (code === "EACCES") {
          reject(
            new DockerUnavailableError(
              `permission denied on ${this.socketPath} (admin-rpc user can't read the socket)`,
            ),
          );
          return;
        }
        reject(err);
      });
      req.end();
    });
  }

  async restart(
    containerName: string,
    options: { timeoutSec?: number } = {},
  ): Promise<void> {
    const qs = options.timeoutSec ? `?t=${options.timeoutSec}` : "";
    await this.request(
      "POST",
      `/containers/${encodeURIComponent(containerName)}/restart${qs}`,
      { expectStatuses: [204] },
    );
  }

  async stop(
    containerName: string,
    options: { timeoutSec?: number } = {},
  ): Promise<void> {
    const qs = options.timeoutSec ? `?t=${options.timeoutSec}` : "";
    // 304 = "already stopped": treat as success so a `lifecycle.stop`
    // op on a stopped container completes idempotently.
    await this.request(
      "POST",
      `/containers/${encodeURIComponent(containerName)}/stop${qs}`,
      { expectStatuses: [204, 304] },
    );
  }

  async start(containerName: string): Promise<void> {
    // 304 = "already started": same idempotent treatment as stop.
    await this.request(
      "POST",
      `/containers/${encodeURIComponent(containerName)}/start`,
      { expectStatuses: [204, 304] },
    );
  }

  async tailLogs(
    containerName: string,
    options: { lines?: number; sinceUnixSec?: number; timestamps?: boolean } = {},
  ): Promise<string> {
    const params = new URLSearchParams({ stdout: "1", stderr: "1" });
    if (options.sinceUnixSec !== undefined) {
      // Slicing by time: take every line in the window, not a fixed tail.
      params.set("since", String(Math.floor(options.sinceUnixSec)));
      params.set("tail", "all");
    } else {
      params.set("tail", String(options.lines ?? 50));
    }
    params.set("timestamps", options.timestamps ? "1" : "0");
    const path = `/containers/${encodeURIComponent(
      containerName,
    )}/logs?${params.toString()}`;
    const buf = await this.request("GET", path, {
      expectStatuses: [200],
      raw: true,
    });
    return decodeLogStream(buf as Buffer);
  }

  async stats(containerName: string): Promise<ContainerResources> {
    const json = await this.requestJson(
      "GET",
      `/containers/${encodeURIComponent(containerName)}/stats?stream=false`,
    );
    return parseContainerStats(json as ContainerStatsPayload);
  }

  async waitForStopped(
    containerName: string,
    options: {
      timeoutMs: number;
      pollIntervalMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<ContainerInspect> {
    const interval = options.pollIntervalMs ?? 1_000;
    const deadline = Date.now() + options.timeoutMs;
    let last: ContainerInspect | null = null;
    while (Date.now() < deadline) {
      if (options.signal?.aborted) {
        throw new Error("waitForStopped aborted");
      }
      try {
        last = await this.inspect(containerName);
      } catch (err) {
        if (err instanceof DockerNotFoundError) {
          // Container removed mid-wait: treat as stopped.
          throw err;
        }
        throw err;
      }
      if (!last.running) return last;
      await sleep(interval);
    }
    if (last) return last;
    throw new Error("waitForStopped hit deadline with no inspect data");
  }

  async waitForHealthy(
    containerName: string,
    options: {
      timeoutMs: number;
      pollIntervalMs?: number;
      signal?: AbortSignal;
      fatalLogScan?: (logTail: string) => string | null;
    },
  ): Promise<ContainerInspect> {
    const interval = options.pollIntervalMs ?? 2_000;
    const deadline = Date.now() + options.timeoutMs;
    let last: ContainerInspect | null = null;
    while (Date.now() < deadline) {
      if (options.signal?.aborted) {
        throw new Error("waitForHealthy aborted");
      }
      try {
        last = await this.inspect(containerName);
      } catch (err) {
        // Container can briefly disappear mid-restart; tolerate and
        // retry up to the deadline.
        if (err instanceof DockerNotFoundError) {
          await sleep(interval);
          continue;
        }
        throw err;
      }
      // Terminal: container exited (non-zero or zero): return so the
      // caller can read exitCode + tail logs.
      if (!last.running && last.state === "exited") return last;
      if (last.health === "healthy") return last;
      // "none" means the image declared no healthcheck; treat "running"
      // as good enough so we don't hang indefinitely.
      if (last.health === "none" && last.running) return last;
      // Not healthy yet. Before sleeping, let an opt-in scanner short-circuit
      // on a known-fatal boot line — a crash-looping container rarely gets
      // caught in the exited terminal above (the daemon restarts it between
      // polls), so without this it would ride out the full timeout.
      if (options.fatalLogScan) {
        const tail = await this.tailLogs(containerName, { lines: 50 }).catch(
          () => "",
        );
        const fatal = tail ? options.fatalLogScan(tail) : null;
        if (fatal) throw new Error(fatal);
      }
      await sleep(interval);
    }
    if (last) return last;
    throw new Error("waitForHealthy hit deadline with no inspect data");
  }

  private async requestJson(method: string, path: string): Promise<unknown> {
    const buf = await this.request(method, path, { expectStatuses: [200] });
    return JSON.parse((buf as Buffer).toString("utf8"));
  }

  private request(
    method: string,
    path: string,
    options: {
      expectStatuses: number[];
      raw?: boolean;
      body?: string;
      contentType?: string;
    },
  ): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      if (!existsSync(this.socketPath)) {
        reject(
          new DockerUnavailableError(
            `docker socket not found at ${this.socketPath}`,
          ),
        );
        return;
      }
      const headers: Record<string, string> = { Host: "localhost" };
      if (options.body !== undefined) {
        headers["Content-Type"] = options.contentType ?? "application/json";
        headers["Content-Length"] = String(Buffer.byteLength(options.body));
      }
      const req = http.request(
        {
          socketPath: this.socketPath,
          method,
          path,
          headers,
          timeout: this.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c as Buffer));
          res.on("end", () => {
            const body = Buffer.concat(chunks);
            const status = res.statusCode ?? 0;
            if (status === 404) {
              reject(
                new DockerNotFoundError(
                  `${method} ${path} → 404 (container missing?)`,
                ),
              );
              return;
            }
            if (!options.expectStatuses.includes(status)) {
              reject(
                new Error(
                  `${method} ${path} → ${status}: ${body
                    .toString("utf8")
                    .slice(0, 500)}`,
                ),
              );
              return;
            }
            resolve(body);
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new Error(`docker request timed out: ${method} ${path}`));
      });
      req.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          reject(
            new DockerUnavailableError(
              `docker socket not found at ${this.socketPath}`,
            ),
          );
          return;
        }
        if ((err as NodeJS.ErrnoException).code === "EACCES") {
          reject(
            new DockerUnavailableError(
              `permission denied on ${this.socketPath} (admin-rpc user can't read the socket)`,
            ),
          );
          return;
        }
        reject(err);
      });
      if (options.body !== undefined) req.write(options.body);
      req.end();
    });
  }
}

type ContainerListPayload = {
  Id?: string;
  Names?: string[];
  Image?: string;
  State?: string;
  Status?: string;
  Labels?: Record<string, string>;
};

export function parseContainerSummary(
  json: ContainerListPayload,
): ContainerSummary {
  return {
    id: json.Id ?? "",
    name: (json.Names?.[0] ?? "").replace(/^\//, ""),
    image: json.Image ?? "",
    state: json.State ?? "unknown",
    status: json.Status ?? "",
    labels: json.Labels ?? {},
  };
}

type InspectPayload = {
  Id?: string;
  Name?: string;
  Image?: string;
  State?: {
    Status?: string;
    Running?: boolean;
    StartedAt?: string;
    ExitCode?: number;
    Health?: { Status?: string };
  };
};

export function parseInspect(json: InspectPayload): ContainerInspect {
  const state = json.State ?? {};
  const health = state.Health?.Status as string | undefined;
  return {
    id: json.Id ?? "",
    name: (json.Name ?? "").replace(/^\//, ""),
    status: state.Status ?? "unknown",
    state: state.Status ?? "unknown",
    running: state.Running ?? false,
    startedAt: state.StartedAt ?? null,
    health: normalizeHealth(health),
    exitCode: state.ExitCode ?? null,
    image: json.Image ?? "",
  };
}

// Docker's `stats` JSON. Shapes differ slightly between cgroup v1 and v2
// (`stats.cache` vs `stats.inactive_file`); we read whichever is present.
export type ContainerStatsPayload = {
  cpu_stats?: {
    cpu_usage?: { total_usage?: number; percpu_usage?: number[] | null };
    system_cpu_usage?: number;
    online_cpus?: number;
  };
  precpu_stats?: {
    cpu_usage?: { total_usage?: number };
    system_cpu_usage?: number;
  };
  memory_stats?: {
    usage?: number;
    limit?: number;
    stats?: { cache?: number; inactive_file?: number };
  };
  // Per-interface cumulative byte counters. Absent when the container shares
  // another's network namespace or stats was read without networking.
  networks?: Record<string, { rx_bytes?: number; tx_bytes?: number }>;
};

// Container memory working-set + best-effort CPU%. Memory "usage" from
// the kernel includes reclaimable page cache; subtracting the inactive
// file cache (cgroup v2) or `cache` (v1) yields the working set docker
// itself reports. CPU% needs two samples to diff: a `stream=false`
// read has no prior sample, so `cpuPercent` is null whenever the delta
// can't be computed rather than reporting a bogus 0.
export function parseContainerStats(
  json: ContainerStatsPayload,
): ContainerResources {
  const mem = json.memory_stats ?? {};
  const rawUsage = numberOr(mem.usage, null);
  const reclaimable =
    numberOr(mem.stats?.inactive_file, null) ??
    numberOr(mem.stats?.cache, null) ??
    0;
  const memoryUsageBytes =
    rawUsage == null ? null : Math.max(0, rawUsage - reclaimable);
  const limit = numberOr(mem.limit, null);
  // Docker reports the host's total memory as the "limit" when the
  // container is unconstrained: still a useful denominator, keep it.
  const memoryLimitBytes = limit != null && limit > 0 ? limit : null;

  const net = sumNetworkBytes(json.networks);
  const cpu = json.cpu_stats;
  const onlineCpus =
    numberOr(cpu?.online_cpus, null) ??
    (cpu?.cpu_usage?.percpu_usage?.length || null);

  return {
    memoryUsageBytes,
    memoryLimitBytes,
    cpuPercent: computeCpuPercent(json),
    cpuTotalUsage: numberOr(cpu?.cpu_usage?.total_usage, null),
    systemCpuUsage: numberOr(cpu?.system_cpu_usage, null),
    onlineCpus,
    networkRxBytes: net.rx,
    networkTxBytes: net.tx,
  };
}

// Sum the cumulative rx/tx counters across every interface. Returns null
// (not 0) when no `networks` block was present, so a sampler can tell "no
// data" apart from "an idle interface". Cumulative counters reset when the
// container restarts; rate derivation downstream handles the reset.
function sumNetworkBytes(
  networks: ContainerStatsPayload["networks"],
): { rx: number | null; tx: number | null } {
  if (!networks || typeof networks !== "object") return { rx: null, tx: null };
  let rx: number | null = null;
  let tx: number | null = null;
  for (const iface of Object.values(networks)) {
    const r = numberOr(iface?.rx_bytes, null);
    const t = numberOr(iface?.tx_bytes, null);
    if (r != null) rx = (rx ?? 0) + r;
    if (t != null) tx = (tx ?? 0) + t;
  }
  return { rx, tx };
}

function computeCpuPercent(json: ContainerStatsPayload): number | null {
  const cpu = json.cpu_stats;
  const pre = json.precpu_stats;
  const cpuTotal = numberOr(cpu?.cpu_usage?.total_usage, null);
  const preTotal = numberOr(pre?.cpu_usage?.total_usage, null);
  const systemNow = numberOr(cpu?.system_cpu_usage, null);
  const systemPre = numberOr(pre?.system_cpu_usage, null);
  if (
    cpuTotal == null ||
    preTotal == null ||
    systemNow == null ||
    systemPre == null
  ) {
    return null;
  }
  const cpuDelta = cpuTotal - preTotal;
  const systemDelta = systemNow - systemPre;
  if (cpuDelta <= 0 || systemDelta <= 0) return null;
  const cores =
    numberOr(cpu?.online_cpus, null) ??
    (cpu?.cpu_usage?.percpu_usage?.length || 1);
  return Math.round((cpuDelta / systemDelta) * cores * 100 * 10) / 10;
}

function numberOr<T>(value: unknown, fallback: T): number | T {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

function normalizeHealth(h: string | undefined): ContainerHealth {
  if (h === "healthy") return "healthy";
  if (h === "starting") return "starting";
  if (h === "unhealthy") return "unhealthy";
  return "none";
}

// Docker multiplexes stdout/stderr into an 8-byte-framed stream when the
// container is not attached to a TTY. Each frame is:
//   [stream(1)][0,0,0][len(4 BE)][payload]
// For TTY containers, output is plain bytes. We try framed decoding
// first; if the frames don't line up cleanly we fall back to plain.
export function decodeLogStream(buf: Buffer): string {
  if (buf.length === 0) return "";
  let out = "";
  let offset = 0;
  while (offset + 8 <= buf.length) {
    const stream = buf[offset];
    // First byte must be 0/1/2 and the next three must be zero for a
    // valid frame header.
    if (
      (stream !== 0 && stream !== 1 && stream !== 2) ||
      buf[offset + 1] !== 0 ||
      buf[offset + 2] !== 0 ||
      buf[offset + 3] !== 0
    ) {
      // Not a framed stream: return the raw bytes.
      return buf.toString("utf8");
    }
    const len = buf.readUInt32BE(offset + 4);
    const end = offset + 8 + len;
    if (end > buf.length) break;
    out += buf.subarray(offset + 8, end).toString("utf8");
    offset = end;
  }
  return out;
}

// Scans the NDJSON body of a `POST /images/create` response for an error line.
// The daemon emits one JSON object per line; a failed pull (bad tag, auth,
// network) shows up as `{"error": "...", "errorDetail": {...}}` even though the
// HTTP status was 200. Returns the first error message found, or null.
export function findPullStreamError(body: string): string | null {
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as { error?: unknown };
      if (typeof obj.error === "string" && obj.error) return obj.error;
    } catch {
      // Partial/non-JSON line: ignore and keep scanning.
    }
  }
  return null;
}

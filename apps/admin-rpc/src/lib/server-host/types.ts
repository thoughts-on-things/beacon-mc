// Where the Minecraft server runs, and how admin-rpc drives it.
//
// admin-rpc manages one Minecraft server. Everything it does to that server's
// lifecycle (start, stop, restart, read its state, logs and resource usage,
// replace it with a new definition) goes through a `ServerHost`, so the
// executor and the verbs never name the mechanism:
//
//   docker   the server is a sibling container reached over the Docker socket
//            (the compose install).
//   process  the server is a child process of admin-rpc inside one all-in-one
//            container, for platforms that offer no Docker socket.
//
// How Beacon *talks* to the running server (RCON, the Management Protocol) is
// a separate concern: see lib/server/index.ts.

import type { ServerRuntimeId } from "@beacon/shared/server-loader";
import type { ContainerResources } from "@beacon/shared/server-performance";
import type { DB } from "../../db/client.js";

export type ServerHostKind = "docker" | "process";

export type ServerHealth = "starting" | "healthy" | "unhealthy" | "none";

/** The server's lifecycle state at one moment. */
export type ServerState = {
  id: string;
  name: string;
  status: string;
  state: string;
  running: boolean;
  startedAt: string | null;
  health: ServerHealth;
  exitCode: number | null;
  image: string;
};

export type PublishedPort = {
  protocol: "tcp" | "udp";
  serverPort: number;
  hostPort: number;
};

/** State plus the configuration the server was started with. */
export type ServerSnapshot = ServerState & {
  env: string[];
  // Carries Beacon's managed marker: its env and image are reconciled by
  // Beacon, so the deploy tooling must not revert it to its seed config.
  managed: boolean;
  ports: PublishedPort[];
};

/**
 * What a replacement starts from: the current server, or one synthesized from
 * what the host remembered when the server has gone missing.
 */
export type ServerDefinition = {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly env: readonly string[];
  readonly managed: boolean;
  /** Synthesized because the server is gone; there is nothing to stop. */
  readonly materialized: boolean;
  /** The last Java (itzg) image this server ran, kept across runtime switches. */
  readonly javaImage: string | undefined;
};

export type HostLog = (level: "info" | "warn" | "error", message: string) => void;

export type LogQuery = {
  lines?: number;
  sinceUnixSec?: number;
  // Prefix each line with its RFC 3339 timestamp and a space.
  timestamps?: boolean;
};

export type WaitOptions = {
  timeoutMs: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
};

export type WaitForHealthyOptions = WaitOptions & {
  // Called with a fresh log tail on each not-yet-healthy poll. Return a reason
  // to abort the wait at once (the wait throws it); null keeps waiting.
  fatalLogScan?: (logTail: string) => string | null;
};

export type BootSpec = {
  image: string;
  env: string[];
  // The runtime the previous server ran and the one this boot targets. A
  // switch reshapes the server (entrypoint, data mount, user) instead of
  // carrying the previous shape forward.
  fromRuntime: ServerRuntimeId;
  toRuntime: ServerRuntimeId;
};

/**
 * One in-flight replacement of the server. The previous server is parked (not
 * destroyed) until `commit`, so any failure can `rollback` to it.
 */
export interface ServerReplacement {
  /** Create the new server from `spec`; returns its id. Start it with `host.start()`. */
  create(spec: BootSpec): Promise<string>;
  /** Tear down the new server so another attempt can be created. */
  discardAttempt(): Promise<void>;
  /** Tear down the new server and restart the parked one. Never throws. */
  rollback(why: string): Promise<void>;
  /** The new server is verified: drop the parked one. Never throws. */
  commit(): Promise<void>;
}

export interface ServerHost {
  readonly kind: ServerHostKind;
  /** The server's name on this host, for logs. */
  readonly name: string;
  /** How long `release` may take, so admin-rpc's shutdown waits for it. */
  readonly releaseGraceMs: number;

  /** admin-rpc started: bring the server up if this host owns its lifecycle. */
  resume(): Promise<void>;
  /** admin-rpc is shutting down: stop the server if it can't outlive us. */
  release(): Promise<void>;

  /** Throws when the server is missing or the host is unreachable. */
  inspect(): Promise<ServerSnapshot>;
  stats(): Promise<ContainerResources>;
  logs(query?: LogQuery): Promise<string>;
  /**
   * Make the files under `paths` readable and writable by both Beacon and the
   * server. Call it before reading files the server wrote, and after putting
   * files in place for it. A no-op where both run as one user.
   */
  shareFiles(paths: readonly string[]): Promise<void>;
  /** Types one line into the server's console (stdin). */
  writeStdin(line: string): Promise<void>;

  start(): Promise<void>;
  /** Stops gracefully, killing the server after `graceSec`. Stopped is a no-op. */
  stop(options: { graceSec: number }): Promise<void>;
  restart(options: { graceSec: number }): Promise<void>;
  /**
   * Polls until healthy, exited, or the deadline. Resolves with the final
   * state: the caller decides whether `unhealthy`/`exited` is a failure.
   */
  waitForHealthy(options: WaitForHealthyOptions): Promise<ServerState>;
  waitForStopped(options: WaitOptions): Promise<ServerState>;

  /**
   * The definition a replacement starts from. When the server is gone, the
   * host synthesizes one from what it remembered (`materialized: true`), or
   * throws when it has nothing to go on.
   */
  definition(context: { db: DB; log: HostLog }): Promise<ServerDefinition>;
  /** Remember a live definition so a missing server can be materialized later. */
  remember(
    def: ServerDefinition,
    context: { db: DB; managedKeys: readonly string[]; javaImage: string | undefined },
  ): void;
  /**
   * Why this host can't boot `image` on `runtime`, or null when it can. Checked
   * before anything destructive, so an unsupported change leaves the server up.
   */
  unsupportedBoot(target: { image: string; runtime: ServerRuntimeId }): string | null;
  imageAvailable(image: string): Promise<boolean>;
  pullImage(image: string): Promise<void>;
  /**
   * Whether `env` needs host-level settings the current server can't change
   * in place (resource limits), so an otherwise identical env still replaces it.
   */
  needsReshape(def: ServerDefinition, env: readonly string[]): boolean;
  /** Park the current server and return a replacement in progress. */
  beginReplace(
    def: ServerDefinition,
    context: { log: HostLog },
  ): Promise<ServerReplacement>;
}

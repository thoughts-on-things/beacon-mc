// The process server host: the Minecraft server is a child process of
// admin-rpc, in the same container, for platforms that run one container and
// offer no Docker socket (the all-in-one `beacon/server` image).
//
// The image bakes in one server runtime (itzg's `/start`, behind Beacon's
// smart-sleep entrypoint), so this host can change the server's env but not its
// image: a version that needs another Java, or a switch to Pumpkin, is refused
// before anything stops (`unsupportedBoot`).
//
// The server's env is admin-rpc's own environment (the platform's config, with
// Beacon's secrets removed) plus what Beacon applied on top, persisted next to
// the database so it survives restarts and image upgrades. Like the Docker
// install's `restart: unless-stopped`, the server comes back after a crash or a
// restart of the instance unless an operator stopped it.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:os";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { ServerRuntimeId } from "@beacon/shared/server-loader";
import type { ContainerResources } from "@beacon/shared/server-performance";
import { envArrayToMap } from "@beacon/shared/managed-env-service";

import { readContainerResources } from "./cgroup-stats.js";
import { LogBuffer, type LogQuery } from "./log-buffer.js";
import type {
  BootSpec,
  HostLog,
  ServerDefinition,
  ServerHealth,
  ServerHost,
  ServerReplacement,
  ServerSnapshot,
  ServerState,
  WaitForHealthyOptions,
  WaitOptions,
} from "./types.js";

export type ProcessServerHostOptions = {
  name: string;
  /** The server command, e.g. the smart-sleep entrypoint in front of `/start`. */
  command: readonly string[];
  cwd: string;
  /** The server image this container was built from (its Java runtime). */
  image: string;
  /** Exits 0 when the server is healthy (itzg's `mc-health`); null: none. */
  healthCommand: readonly string[] | null;
  /** Where the applied env and the operator's stop survive restarts. */
  stateFile: string;
  /** admin-rpc's environment: the server's base env. */
  baseEnv: NodeJS.ProcessEnv;
  /** Health stays `starting`, not `unhealthy`, this long after a start. */
  startPeriodMs?: number;
  /** First delay before bringing a crashed server back; doubles per quick crash. */
  restartDelayMs?: number;
  /** Grace for the server to save and exit on admin-rpc's shutdown. */
  stopGraceSec?: number;
  /**
   * Where the server's output is mirrored, so the platform's log view shows
   * it as `docker logs` does for the container. Default: admin-rpc's stdout.
   */
  echo?: NodeJS.WritableStream | null;
  // Test seams.
  spawn?: typeof spawn;
  probe?: () => Promise<boolean>;
  stats?: () => Promise<ContainerResources>;
};

type PersistedState = {
  // What Beacon applied on top of the base env.
  set: Record<string, string>;
  unset: string[];
  // Beacon has applied env to this server at least once.
  managed: boolean;
  // An operator stopped the server: keep it down across restarts.
  stopped: boolean;
};

type Run = {
  child: ChildProcess;
  pid: number;
  startedAt: Date;
  exit: { code: number | null } | null;
  exited: Promise<void>;
};

const EMPTY_STATE: PersistedState = { set: {}, unset: [], managed: false, stopped: false };
const HEALTH_CACHE_MS = 5_000;
const HEALTH_TIMEOUT_MS = 10_000;
const KILL_WAIT_MS = 10_000;
const QUICK_CRASH_MS = 60_000;
const MAX_RESTART_DELAY_MS = 60_000;

// Beacon's own secrets stay out of the server's env: plugins and mods run
// third-party code in that process. RCON_PASSWORD is the server's own.
const SECRET_ENV = /(SECRET|TOKEN|PASSWORD|_KEY)$/;
const SERVER_SECRET_ENV = new Set(["RCON_PASSWORD"]);

export function isServerEnvKey(key: string): boolean {
  if (key.startsWith("BEACON_") || key.startsWith("NODE_") || key.startsWith("npm_")) return false;
  return SERVER_SECRET_ENV.has(key) || !SECRET_ENV.test(key);
}

export class ProcessServerHost implements ServerHost {
  readonly kind = "process" as const;
  readonly name: string;
  readonly releaseGraceMs: number;
  private readonly options: Required<
    Omit<ProcessServerHostOptions, "probe" | "stats" | "spawn" | "echo">
  > & Pick<ProcessServerHostOptions, "probe">;
  private readonly echo: NodeJS.WritableStream | null;
  private readonly spawnChild: typeof spawn;
  private readonly readStats: () => Promise<ContainerResources>;
  private readonly baseEnv: Record<string, string>;
  private readonly output = new LogBuffer();
  private state: PersistedState | null = null;
  private run: Run | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private quickCrashes = 0;
  private health: { at: number; ok: Promise<boolean> } | null = null;

  constructor(options: ProcessServerHostOptions) {
    this.name = options.name;
    this.options = {
      startPeriodMs: 120_000,
      restartDelayMs: 5_000,
      stopGraceSec: 45,
      ...options,
    };
    this.releaseGraceMs = (this.options.stopGraceSec + 5) * 1_000;
    this.spawnChild = options.spawn ?? spawn;
    this.echo = options.echo === undefined ? process.stdout : options.echo;
    this.readStats = options.stats ?? (() => readContainerResources());
    this.baseEnv = Object.fromEntries(
      Object.entries(options.baseEnv).filter(
        (entry): entry is [string, string] => entry[1] !== undefined && isServerEnvKey(entry[0]),
      ),
    );
  }

  async resume(): Promise<void> {
    const state = await this.loadState();
    if (state.stopped) {
      this.note("[beacon] server was stopped by an operator; not starting it");
      return;
    }
    await this.spawnServer();
  }

  async release(): Promise<void> {
    this.clearRestart();
    await this.stopChild(this.options.stopGraceSec);
  }

  async inspect(): Promise<ServerSnapshot> {
    const state = await this.loadState();
    return {
      ...(await this.currentState()),
      env: this.envList(state),
      managed: state.managed,
      // The platform publishes the container's ports; there is no mapping here.
      ports: [],
    };
  }

  stats(): Promise<ContainerResources> {
    return this.readStats();
  }

  async logs(query?: LogQuery): Promise<string> {
    return this.output.read(query);
  }

  async writeStdin(line: string): Promise<void> {
    const stdin = this.run && !this.run.exit ? this.run.child.stdin : null;
    if (!stdin?.writable) throw new Error("Minecraft server is not running");
    await new Promise<void>((resolve, reject) =>
      stdin.write(`${line}\n`, (err) => (err ? reject(err) : resolve())),
    );
  }

  async start(): Promise<void> {
    await this.saveState({ ...(await this.loadState()), stopped: false });
    if (this.isRunning()) return;
    await this.spawnServer();
  }

  async stop({ graceSec }: { graceSec: number }): Promise<void> {
    await this.saveState({ ...(await this.loadState()), stopped: true });
    this.clearRestart();
    await this.stopChild(graceSec);
  }

  async restart({ graceSec }: { graceSec: number }): Promise<void> {
    this.clearRestart();
    await this.stopChild(graceSec);
    await this.start();
  }

  async waitForHealthy(options: WaitForHealthyOptions): Promise<ServerState> {
    const interval = options.pollIntervalMs ?? 2_000;
    const deadline = Date.now() + options.timeoutMs;
    let last: ServerState | null = null;
    while (Date.now() < deadline) {
      if (options.signal?.aborted) throw new Error("waitForHealthy aborted");
      last = await this.currentState();
      if (!last.running && this.restartTimer === null) return last;
      if (last.health === "healthy") return last;
      if (last.health === "none" && last.running) return last;
      if (options.fatalLogScan) {
        const fatal = options.fatalLogScan(this.output.read({ lines: 50 }));
        if (fatal) throw new Error(fatal);
      }
      await sleep(interval);
    }
    if (last) return last;
    throw new Error("waitForHealthy hit deadline with no state");
  }

  async waitForStopped(options: WaitOptions): Promise<ServerState> {
    const deadline = Date.now() + options.timeoutMs;
    while (this.isRunning() && Date.now() < deadline) {
      if (options.signal?.aborted) throw new Error("waitForStopped aborted");
      await sleep(options.pollIntervalMs ?? 1_000);
    }
    return this.currentState();
  }

  async definition(): Promise<ServerDefinition> {
    const state = await this.loadState();
    return {
      id: this.run ? `pid-${this.run.pid}` : "",
      name: this.name,
      image: this.options.image,
      env: this.envList(state),
      managed: state.managed,
      // The command is part of the image: the server can always be created.
      materialized: false,
      javaImage: undefined,
    };
  }

  // The applied env is persisted on every create; nothing else to remember.
  remember(): void {}

  unsupportedBoot({ image, runtime }: { image: string; runtime: ServerRuntimeId }): string | null {
    if (runtime !== "itzg") {
      return `this beacon runs in the all-in-one image, which ships the Java (itzg) server only; the ${runtime} runtime needs the Docker install`;
    }
    if (image !== this.options.image) {
      return `this beacon runs in the all-in-one image, which ships ${this.options.image}; this change needs ${image}. Pick a version that runs on it, or set BEACON_JAVA_VERSION to its Java`;
    }
    return null;
  }

  async imageAvailable(image: string): Promise<boolean> {
    return image === this.options.image;
  }

  async pullImage(image: string): Promise<void> {
    throw new Error(`can't pull ${image}: the server runtime is built into this image`);
  }

  // Resource limits belong to the platform, not to the server.
  needsReshape(): boolean {
    return false;
  }

  async beginReplace(
    _def: ServerDefinition,
    { log }: { log: HostLog },
  ): Promise<ServerReplacement> {
    const previous = await this.loadState();
    const discardAttempt = async () => {
      this.clearRestart();
      await this.stopChild(10);
    };
    return {
      create: async (spec: BootSpec) => {
        const unsupported = this.unsupportedBoot({ image: spec.image, runtime: spec.toRuntime });
        if (unsupported) throw new Error(unsupported);
        await this.saveState({ ...this.diffFromBase(spec.env), managed: true, stopped: false });
        return `process-${Date.now()}`;
      },
      discardAttempt,
      // Like the Docker host restarting the parked container: the previous
      // env comes back up, whatever stopped the server for the replacement.
      rollback: async (why: string) => {
        log("warn", `rolling back to the previous server env (${why})`);
        try {
          await discardAttempt();
          await this.saveState({ ...previous, stopped: false });
          await this.spawnServer();
          log("info", "rollback: previous server env restored and started");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log("error", `rollback failed: ${msg}`);
        }
      },
      commit: async () => {},
    };
  }

  // ---- internals ----

  private note(text: string): void {
    this.output.note(text);
    this.echo?.write(`${text}\n`);
  }

  private isRunning(): boolean {
    return this.run !== null && this.run.exit === null;
  }

  private async currentState(): Promise<ServerState> {
    const run = this.run;
    const running = this.isRunning();
    const status = running ? "running" : this.restartTimer ? "restarting" : run ? "exited" : "created";
    return {
      id: run ? `pid-${run.pid}` : "",
      name: this.name,
      status,
      state: status,
      running,
      startedAt: run ? run.startedAt.toISOString() : null,
      health: running && run ? await this.healthOf(run) : "none",
      exitCode: run?.exit?.code ?? null,
      image: this.options.image,
    };
  }

  private async healthOf(run: Run): Promise<ServerHealth> {
    const probe = this.options.probe ?? this.defaultProbe();
    if (!probe) return "none";
    const now = Date.now();
    if (!this.health || now - this.health.at > HEALTH_CACHE_MS) {
      this.health = { at: now, ok: probe().catch(() => false) };
    }
    if (await this.health.ok) return "healthy";
    return now - run.startedAt.getTime() < this.options.startPeriodMs ? "starting" : "unhealthy";
  }

  private defaultProbe(): (() => Promise<boolean>) | null {
    const [cmd, ...args] = this.options.healthCommand ?? [];
    if (!cmd) return null;
    return () =>
      new Promise((resolve) => {
        execFile(cmd, args, { timeout: HEALTH_TIMEOUT_MS, env: this.childEnv() }, (err) =>
          resolve(!err),
        );
      });
  }

  private async spawnServer(): Promise<void> {
    if (this.isRunning()) return;
    this.clearRestart();
    const state = await this.loadState();
    const [cmd, ...args] = this.options.command;
    if (!cmd) throw new Error("no server command configured (BEACON_SERVER_COMMAND)");
    const child = this.spawnChild(cmd, args, {
      cwd: this.options.cwd,
      env: this.childEnv(state),
      stdio: ["pipe", "pipe", "pipe"],
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", (err) =>
        reject(new Error(`could not start the Minecraft server: ${err.message}`)),
      );
    });
    child.on("error", (err) => this.note(`[beacon] server process error: ${err.message}`));
    const capture = (chunk: string) => {
      this.output.write(chunk);
      this.echo?.write(chunk);
    };
    child.stdout?.setEncoding("utf8").on("data", capture);
    child.stderr?.setEncoding("utf8").on("data", capture);
    const run: Run = {
      child,
      pid: child.pid ?? 0,
      startedAt: new Date(),
      exit: null,
      exited: once(child, "exit").then(([code, signal]) => {
        // Like Docker: a signal death reports 128 + the signal number.
        const signo = signal ? constants.signals[signal as NodeJS.Signals] : undefined;
        run.exit = { code: typeof code === "number" ? code : signo ? 128 + signo : null };
        this.note(
          `[beacon] server exited (${code !== null ? `code ${code}` : `signal ${signal}`})`,
        );
        this.onExit(run);
      }),
    };
    this.run = run;
    this.health = null;
    this.note(`[beacon] started the Minecraft server (pid ${run.pid})`);
  }

  // Like `restart: unless-stopped`: a server that exits on its own comes back,
  // backing off (up to a minute, as Docker does) while it keeps crashing fast.
  private onExit(run: Run): void {
    if (this.stopping || this.state?.stopped) return;
    const lived = Date.now() - run.startedAt.getTime();
    this.quickCrashes = lived < QUICK_CRASH_MS ? this.quickCrashes + 1 : 0;
    const delay = Math.min(
      this.options.restartDelayMs * 2 ** Math.max(0, this.quickCrashes - 1),
      MAX_RESTART_DELAY_MS,
    );
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.spawnServer().catch((err: Error) => this.note(`[beacon] ${err.message}`));
    }, delay);
    this.restartTimer.unref();
  }

  private async stopChild(graceSec: number): Promise<void> {
    const run = this.run;
    if (!run || run.exit) return;
    this.stopping = true;
    try {
      run.child.kill("SIGTERM");
      if (await timedOut(run.exited, graceSec * 1_000)) {
        this.note(`[beacon] server ignored SIGTERM for ${graceSec}s; killing it`);
        run.child.kill("SIGKILL");
        await timedOut(run.exited, KILL_WAIT_MS);
      }
    } finally {
      this.stopping = false;
    }
  }

  private clearRestart(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  private childEnv(state: PersistedState = this.state ?? EMPTY_STATE): Record<string, string> {
    const env: Record<string, string> = { ...this.baseEnv };
    for (const key of state.unset) delete env[key];
    return { ...env, ...state.set };
  }

  private envList(state: PersistedState): string[] {
    return Object.entries(this.childEnv(state)).map(([key, value]) => `${key}=${value}`);
  }

  // What the desired env changes relative to the base: so a later change to the
  // platform's config still reaches the server unless Beacon overrides it.
  private diffFromBase(env: readonly string[]): Pick<PersistedState, "set" | "unset"> {
    const desired = Object.fromEntries(
      Object.entries(envArrayToMap(env)).filter(([key]) => isServerEnvKey(key)),
    );
    const set: Record<string, string> = {};
    for (const [key, value] of Object.entries(desired)) {
      if (this.baseEnv[key] !== value) set[key] = value;
    }
    const unset = Object.keys(this.baseEnv).filter((key) => !(key in desired));
    return { set, unset };
  }

  private async loadState(): Promise<PersistedState> {
    if (this.state) return this.state;
    try {
      const raw = JSON.parse(await readFile(this.options.stateFile, "utf8")) as Partial<PersistedState>;
      this.state = {
        set: raw.set ?? {},
        unset: raw.unset ?? [],
        managed: raw.managed ?? false,
        stopped: raw.stopped ?? false,
      };
    } catch {
      this.state = { ...EMPTY_STATE };
    }
    return this.state;
  }

  private async saveState(state: PersistedState): Promise<void> {
    this.state = state;
    const file = this.options.stateFile;
    await mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, file);
  }
}

/** Waits for `done` up to `ms`; true when the time ran out first. */
async function timedOut(done: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), ms);
  });
  try {
    return await Promise.race([done.then(() => false), expired]);
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

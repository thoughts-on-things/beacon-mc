import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createOperation,
  getOperation,
  listOperationLog,
  startOperation,
} from "@beacon/shared/operations-service";
import type { OperationKind } from "@beacon/shared/db";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import {
  OperationsExecutor,
  assessLoaderWorldCompat,
  assessVersionDowngrade,
  lifecycleRecreateHandler,
  lifecycleRestartHandler,
  lifecycleStartHandler,
  lifecycleStopHandler,
  recreatePayload,
  ensureUdpPortBinding,
  type OperationContext,
  type OperationHandler,
} from "./operations-executor.js";
import { getLoaderById } from "@beacon/shared/server-loader";
import {
  getWorldVersion,
  recordWorldVersion,
} from "@beacon/shared/worlds-service";
import { writeWorldLevelDat } from "./level-dat-fixture.js";
import {
  type ContainerInspect,
  type ContainerRawInspect,
  type DockerClient,
} from "./docker.js";
import {
  getLiveContainerEnv,
  invalidateLiveContainerEnvCache,
} from "./live-container-env.js";
import {
  envArrayToMap,
  getAppliedPropertiesLedger,
  getManagedEnv,
  setAppliedPropertiesLedger,
  setManagedEnv,
} from "@beacon/shared/managed-env-service";
import {
  getActiveLoadoutId,
  getAppliedLoadout,
  getLoadout,
  saveLoadout,
  setActiveLoadoutId,
} from "@beacon/shared/loadouts-service";
import {
  getContainerHostProfile,
  setContainerHostProfile,
} from "@beacon/shared/container-profile-service";
import type { TextComponent } from "./server/index.js";

// Two downgrade-guard tests below read the current Minecraft version from the
// on-disk world/loadout layout, which resolves differently on Windows. admin-rpc
// runs only on Linux (the tests pass in CI); skip them on Windows rather than
// assert a Linux-only path there.
const WINDOWS_DOWNGRADE_SKIP =
  process.platform === "win32" &&
  "downgrade guard's on-disk version read is Linux-path-specific";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-ops-exec-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw EPERM.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

// Points DATA_DIR at a temp data dir holding an already-generated `world`
// whose level.dat carries no release name (DataVersion only), so the recreate
// downgrade guard can neither prove the world fresh nor order its on-disk
// version against the request, and falls through to the env-string checks.
// Without this the guard's answer depends on whether the host happens to have
// a directory at the default data dir.
function withUnversionedWorld(): { dataDir: string; restore: () => void } {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-unversioned-world-"));
  writeWorldLevelDat(dataDir, "world", { dataVersion: 4671 });
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  return {
    dataDir,
    restore: () => {
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function makeFakeDocker(overrides: Partial<DockerClient> = {}): DockerClient {
  const defaultInspect: ContainerInspect = {
    id: "abc123",
    name: "minecraft",
    status: "running",
    state: "running",
    running: true,
    startedAt: "2026-05-13T10:00:00.000Z",
    health: "healthy",
    exitCode: 0,
    image: "itzg/minecraft-server:java25",
  };
  const stoppedInspect: ContainerInspect = {
    ...defaultInspect,
    status: "exited",
    state: "exited",
    running: false,
    health: "none",
  };
  const defaultRaw = makeRawInspect([
    "VERSION=1.21.4",
    "EULA=TRUE",
    "MOTD=Welcome",
    "TYPE=PAPER",
  ]);
  return {
    async inspect() {
      return defaultInspect;
    },
    async inspectRaw() {
      return defaultRaw;
    },
    async restart() {},
    async stop() {},
    async start() {},
    async remove() {},
    async rename() {},
    async create() {
      return "new-container-id";
    },
    async imageExists() {
      return true;
    },
    async pull() {},
    async tailLogs() {
      return "";
    },
    async listContainers() {
      return [];
    },
    async stats() {
      return {
        memoryUsageBytes: null,
        memoryLimitBytes: null,
        cpuPercent: null,
        cpuTotalUsage: null,
        systemCpuUsage: null,
        onlineCpus: null,
        networkRxBytes: null,
        networkTxBytes: null,
      };
    },
    async waitForHealthy() {
      return defaultInspect;
    },
    async waitForStopped() {
      return stoppedInspect;
    },
    ...overrides,
  };
}

function makeRawInspect(
  env: string[],
  hostConfig: Record<string, unknown> = {},
  image = "itzg/minecraft-server:java25",
): ContainerRawInspect {
  return {
    Id: "abc123",
    Name: "/minecraft",
    Image: image,
    Config: {
      Image: image,
      Env: env,
      Labels: { "com.docker.compose.project": "mc" },
      Healthcheck: {},
    },
    HostConfig: {
      RestartPolicy: { Name: "unless-stopped" },
      Binds: ["./data:/data"],
      PortBindings: { "25565/tcp": [{ HostPort: "25565" }] },
      ...hostConfig,
    },
    NetworkSettings: {
      Networks: {
        mc_default: { Aliases: ["minecraft"] },
      },
    },
  };
}

// The broadcast's plain text, whatever shape of text component it was sent as.
function textOf(message: TextComponent): string {
  if (typeof message === "string") return message;
  if (Array.isArray(message)) return message.map(textOf).join("");
  return (message as { text: string }).text;
}

const idleServer = {
  async ping() {},
  async broadcast() {},
};

const mib = (value: number) => value * 1024 * 1024;

test("executor runs lifecycle.restart end-to-end and stamps succeeded", async () => {
  const { db, cleanup } = withDb();
  try {
    const restartCalls: string[] = [];
    const docker = makeFakeDocker({
      async restart(name) {
        restartCalls.push(name);
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const r = exec.enqueue("lifecycle.restart", { reason: "config edit" }, {
      requestedByUserId: null,
      requestId: "req-1",
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.ok(op);
    assert.equal(op.status, "succeeded");
    assert.equal(op.phase, "done");
    assert.equal(op.progress, 1);
    assert.ok(op.endedAt);

    // The handler called restart against the container name from env
    // (default "minecraft").
    assert.deepEqual(restartCalls, ["minecraft"]);

    // Log captures every phase transition + a "server ping ok" entry.
    const log = listOperationLog(db, r.id);
    const phases = log
      .filter((e) => e.message.startsWith("→ "))
      .map((e) => e.message);
    assert.deepEqual(phases, [
      "→ stopping",
      "→ waiting-healthcheck",
      "→ verifying-server",
    ]);
  } finally {
    cleanup();
  }
});

test("executor rejects second restart while one is already running", async () => {
  const { db, cleanup } = withDb();
  try {
    // Build a "long" handler we control via a deferred promise.
    let release!: () => void;
    const release$ = new Promise<void>((r) => {
      release = r;
    });
    const longHandler: OperationHandler = async (ctx) => {
      ctx.phase("running");
      await release$;
    };
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.restart": longHandler },
    });
    const first = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (first.alreadyRunning) throw new Error("expected fresh enqueue");

    // Wait until the first op transitions to running (synchronous code in
    // runOne flips status; this is microtask-safe).
    await new Promise((r) => setImmediate(r));

    const second = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    assert.equal(second.alreadyRunning, true);
    assert.equal(second.id, first.id);

    release();
    await exec.waitForIdle();

    const op = getOperation(db, first.id);
    assert.equal(op?.status, "succeeded");
  } finally {
    cleanup();
  }
});

test("executor marks failed when handler throws and captures the message", async () => {
  const { db, cleanup } = withDb();
  try {
    const boom: OperationHandler = async (ctx) => {
      ctx.phase("doing-thing");
      throw new Error("kaboom");
    };
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.restart": boom },
    });
    const r = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.equal(op?.errorMessage, "kaboom");
    // The failure preserves the last phase so the postmortem UI can
    // show "failed during doing-thing".
    assert.equal(op?.phase, "doing-thing");

    const log = listOperationLog(db, r.id);
    const lastError = log.filter((e) => e.level === "error").at(-1);
    assert.ok(lastError);
    assert.equal(lastError.message, "kaboom");
  } finally {
    cleanup();
  }
});

test("lifecycleRestartHandler captures last 50 lines + exit code when container dies", async () => {
  const { db, cleanup } = withDb();
  try {
    const tail = "FATAL exception during world load\nshutting down\n";
    const docker = makeFakeDocker({
      async waitForHealthy(): Promise<ContainerInspect> {
        return {
          id: "abc",
          name: "minecraft",
          status: "exited",
          state: "exited",
          running: false,
          startedAt: null,
          health: "none",
          exitCode: 137,
          image: "itzg/minecraft-server:java25",
        };
      },
      async tailLogs() {
        return tail;
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const r = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /code=137/);
    const log = listOperationLog(db, r.id);
    const errLine = log.find((e) =>
      e.message.includes("FATAL exception during world load"),
    );
    assert.ok(errLine, "expected the failure log to include the tail");
    // Failed during waiting-healthcheck: last phase preserved.
    assert.equal(op?.phase, "waiting-healthcheck");
  } finally {
    cleanup();
  }
});

test("lifecycleRestartHandler treats unhealthy as failure and tails logs", async () => {
  const { db, cleanup } = withDb();
  try {
    const docker = makeFakeDocker({
      async waitForHealthy(): Promise<ContainerInspect> {
        return {
          id: "abc",
          name: "minecraft",
          status: "running",
          state: "running",
          running: true,
          startedAt: "2026-05-13T10:00:00.000Z",
          health: "unhealthy",
          exitCode: 0,
          image: "itzg/minecraft-server:java25",
        };
      },
      async tailLogs() {
        return "still warming up\n";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const r = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /unhealthy/);
  } finally {
    cleanup();
  }
});

test("lifecycleRestartHandler fails when the server ping rejects even if health is good", async () => {
  const { db, cleanup } = withDb();
  try {
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: {
        async ping() {
          throw new Error("connect ECONNREFUSED");
        },
        async broadcast() {},
      },
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const r = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /ECONNREFUSED/);
    assert.equal(op?.phase, "verifying-server");
  } finally {
    cleanup();
  }
});

test("recoverInterrupted fails orphaned running rows on boot before any new work is accepted", async () => {
  const { db, cleanup } = withDb();
  try {
    // Pre-seed a "running" row to simulate a crash mid-operation.
    const orphan = createOperation(db, {
      kind: "lifecycle.restart" satisfies OperationKind,
      requestedByUserId: null,
      requestId: null,
      args: null,
    });
    startOperation(db, orphan.id);

    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const n = exec.recoverInterrupted();
    assert.equal(n, 1);
    const reread = getOperation(db, orphan.id);
    assert.equal(reread?.status, "failed");
    assert.match(reread?.errorMessage ?? "", /interrupted by admin-rpc restart/);

    // After recovery, a new restart goes through (no stale "running" row
    // blocks the executor).
    const r = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    assert.equal(r.alreadyRunning, false);
    await exec.waitForIdle();
    assert.equal(getOperation(db, r.id)?.status, "succeeded");
  } finally {
    cleanup();
  }
});

test("runWarningPhase broadcasts a countdown and sleeps until the deadline", async () => {
  const { db, cleanup } = withDb();
  try {
    const broadcasts: string[] = [];
    const sleeps: number[] = [];
    const server = {
      async ping() {},
      async broadcast(message: TextComponent) {
        broadcasts.push(textOf(message));
      },
    };
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const r = exec.enqueue(
      "lifecycle.restart",
      { delaySeconds: 60, warningMessage: "Going down" },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");

    // Initial broadcast + checkpoints at 30s/10s/3s + final.
    assert.ok(broadcasts.length >= 4, `expected ≥4 broadcasts, got ${broadcasts.length}`);
    assert.ok(broadcasts[0]?.includes("Going down"));
    assert.ok(broadcasts.some((m) => m.includes("30s remaining")));
    assert.ok(broadcasts.some((m) => m.includes("10s remaining")));
    assert.ok(broadcasts.some((m) => m.includes("3s remaining")));
    assert.ok(broadcasts[broadcasts.length - 1]?.includes("(now)"));

    // Sleeps sum to the full delay (60s).
    const totalSleep = sleeps.reduce((a, b) => a + b, 0);
    assert.equal(totalSleep, 60 * 1000);

    // The op records the warning phase before the operational phases.
    const log = listOperationLog(db, r.id);
    const phases = log
      .filter((e) => e.message.startsWith("→ "))
      .map((e) => e.message);
    assert.equal(phases[0], "→ warning");
    assert.ok(phases.includes("→ stopping"));
  } finally {
    cleanup();
  }
});

test("runWarningPhase is skipped entirely when delaySeconds is missing or 0", async () => {
  const { db, cleanup } = withDb();
  try {
    const broadcasts: string[] = [];
    const server = {
      async ping() {},
      async broadcast(message: TextComponent) {
        broadcasts.push(textOf(message));
      },
    };
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server,
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const r = exec.enqueue(
      "lifecycle.restart",
      { reason: "no delay" },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(broadcasts.length, 0);
    const log = listOperationLog(db, r.id);
    const phases = log
      .filter((e) => e.message.startsWith("→ "))
      .map((e) => e.message);
    assert.ok(!phases.includes("→ warning"));
  } finally {
    cleanup();
  }
});

test("runWarningPhase tolerates broadcast failures without aborting the op", async () => {
  const { db, cleanup } = withDb();
  try {
    let broadcastAttempts = 0;
    const server = {
      async ping() {},
      async broadcast() {
        broadcastAttempts += 1;
        throw new Error("server unavailable");
      },
    };
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server,
      sleep: async () => {},
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const r = exec.enqueue(
      "lifecycle.restart",
      { delaySeconds: 30 },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    // Operation succeeded despite broadcast failures: warnings are
    // best-effort, the restart itself still ran.
    assert.equal(op?.status, "succeeded");
    assert.ok(broadcastAttempts > 0);
    const log = listOperationLog(db, r.id);
    const warns = log.filter((e) => e.level === "warn");
    assert.ok(warns.some((w) => w.message.includes("broadcast failed")));
  } finally {
    cleanup();
  }
});

test("executor cancel aborts a warning-phase operation before docker restart", async () => {
  const { db, cleanup } = withDb();
  try {
    let restartCalls = 0;
    let sleepEntered!: () => void;
    const sleepEntered$ = new Promise<void>((resolve) => {
      sleepEntered = resolve;
    });
    const docker = makeFakeDocker({
      async restart() {
        restartCalls += 1;
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      sleep: async () => {
        sleepEntered();
        return new Promise<void>(() => {});
      },
      handlers: { "lifecycle.restart": lifecycleRestartHandler },
    });
    const r = exec.enqueue(
      "lifecycle.restart",
      { delaySeconds: 60, warningMessage: "Maintenance" },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");

    await sleepEntered$;
    const cancel = exec.cancel(r.id, { reason: "admin changed plans" });
    assert.equal(cancel.canceled, true);
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "canceled");
    assert.equal(op?.phase, "canceled");
    assert.equal(restartCalls, 0);
    const log = listOperationLog(db, r.id);
    assert.ok(log.some((e) => e.message.includes("admin changed plans")));
  } finally {
    cleanup();
  }
});

test("lifecycleStopHandler stops a running container and records exit code", async () => {
  const { db, cleanup } = withDb();
  try {
    const stopCalls: { name: string; timeoutSec?: number }[] = [];
    const exitedInspect: ContainerInspect = {
      id: "abc",
      name: "minecraft",
      status: "exited",
      state: "exited",
      running: false,
      startedAt: null,
      health: "none",
      exitCode: 0,
      image: "itzg/minecraft-server:java25",
    };
    const docker = makeFakeDocker({
      async stop(name, opts) {
        stopCalls.push({ name, timeoutSec: opts?.timeoutSec });
      },
      async waitForStopped() {
        return exitedInspect;
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.stop": lifecycleStopHandler },
    });
    const r = exec.enqueue("lifecycle.stop", { reason: "maintenance" }, {
      requestedByUserId: null,
      requestId: "req-stop",
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    assert.equal(op?.progress, 1);
    assert.equal(op?.phase, "done");

    // Stop was called against the right container with a grace window.
    assert.equal(stopCalls.length, 1);
    assert.equal(stopCalls[0]?.name, "minecraft");
    assert.equal(stopCalls[0]?.timeoutSec, 45);

    const log = listOperationLog(db, r.id);
    const phases = log
      .filter((e) => e.message.startsWith("→ "))
      .map((e) => e.message);
    assert.deepEqual(phases, ["→ stopping", "→ verifying-stop"]);
  } finally {
    cleanup();
  }
});

test("lifecycleStopHandler is idempotent when the container is already stopped", async () => {
  const { db, cleanup } = withDb();
  try {
    const stoppedInspect: ContainerInspect = {
      id: "abc",
      name: "minecraft",
      status: "exited",
      state: "exited",
      running: false,
      startedAt: null,
      health: "none",
      exitCode: 0,
      image: "itzg/minecraft-server:java25",
    };
    let stopCalled = 0;
    const docker = makeFakeDocker({
      async inspect() {
        return stoppedInspect;
      },
      async stop() {
        stopCalled += 1;
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.stop": lifecycleStopHandler },
    });
    const r = exec.enqueue("lifecycle.stop", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    // We didn't issue a redundant stop: the handler short-circuited
    // and returned `alreadyStopped: true` in its result payload.
    assert.equal(stopCalled, 0);
    assert.match(op?.resultJson ?? "", /alreadyStopped/);
  } finally {
    cleanup();
  }
});

test("lifecycleStopHandler fails when the container is still running after grace", async () => {
  const { db, cleanup } = withDb();
  try {
    const stillRunning: ContainerInspect = {
      id: "abc",
      name: "minecraft",
      status: "running",
      state: "running",
      running: true,
      startedAt: "2026-05-13T10:00:00.000Z",
      health: "healthy",
      exitCode: 0,
      image: "itzg/minecraft-server:java25",
    };
    const docker = makeFakeDocker({
      async waitForStopped() {
        return stillRunning;
      },
      async tailLogs() {
        return "stuck on save-all\n";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.stop": lifecycleStopHandler },
    });
    const r = exec.enqueue("lifecycle.stop", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /did not stop/);
    const log = listOperationLog(db, r.id);
    const errors = log.filter((e) => e.level === "error");
    assert.ok(errors.some((e) => e.message.includes("stuck on save-all")));
  } finally {
    cleanup();
  }
});

test("lifecycleStartHandler boots a stopped container and verifies the server answers", async () => {
  const { db, cleanup } = withDb();
  try {
    const startCalls: string[] = [];
    const docker = makeFakeDocker({
      async start(name) {
        startCalls.push(name);
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.start": lifecycleStartHandler },
    });
    const r = exec.enqueue("lifecycle.start", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    assert.equal(op?.phase, "done");
    assert.deepEqual(startCalls, ["minecraft"]);
    const log = listOperationLog(db, r.id);
    const phases = log
      .filter((e) => e.message.startsWith("→ "))
      .map((e) => e.message);
    assert.deepEqual(phases, [
      "→ starting",
      "→ waiting-healthcheck",
      "→ verifying-server",
    ]);
  } finally {
    cleanup();
  }
});

test("lifecycleStartHandler fails when container exits during boot", async () => {
  const { db, cleanup } = withDb();
  try {
    const exited: ContainerInspect = {
      id: "abc",
      name: "minecraft",
      status: "exited",
      state: "exited",
      running: false,
      startedAt: null,
      health: "none",
      exitCode: 137,
      image: "itzg/minecraft-server:java25",
    };
    const docker = makeFakeDocker({
      async waitForHealthy() {
        return exited;
      },
      async tailLogs() {
        return "FATAL bad chunk format\n";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.start": lifecycleStartHandler },
    });
    const r = exec.enqueue("lifecycle.start", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /exited during start/);
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler stops, renames, creates, starts, and persists managed env", async () => {
  const { db, cleanup } = withDb();
  try {
    const calls: string[] = [];
    let createPayloadSeen: Record<string, unknown> | null = null;
    let renameTo: string | null = null;
    const docker = makeFakeDocker({
      async stop() {
        calls.push("stop");
      },
      async rename(_name, newName) {
        calls.push(`rename:${newName}`);
        renameTo = newName;
      },
      async create(_name, payload) {
        calls.push("create");
        createPayloadSeen = payload;
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
      async remove(name) {
        calls.push(`remove:${name}`);
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { reason: "version bump", envOverrides: { VERSION: "1.21.5" } },
      { requestedByUserId: null, requestId: "req-recreate" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    assert.equal(op?.phase, "done");

    // Verify the call order: stop → rename → create → start → remove
    // (old container).
    const ordered = calls.filter(
      (c) =>
        c === "stop" ||
        c.startsWith("rename:") ||
        c === "create" ||
        c === "start" ||
        c.startsWith("remove:"),
    );
    assert.equal(ordered[0], "stop");
    assert.match(ordered[1] ?? "", /^rename:minecraft-pre-recreate-/);
    assert.equal(ordered[2], "create");
    assert.equal(ordered[3], "start");
    assert.match(ordered[4] ?? "", /^remove:minecraft-pre-recreate-/);

    // Managed env is now the active loadout's last-applied cache (the
    // terraform inversion): with no pre-existing loadout, recreate backfills a
    // default captured from the live container env (VERSION/MOTD/TYPE; EULA is
    // protected and stripped), folds the VERSION edit through, and persists the
    // full desired state — plus LEVEL and Beacon's enforced invariants.
    assert.deepEqual(getManagedEnv(db), {
      VERSION: "1.21.5",
      MOTD: "Welcome",
      TYPE: "PAPER",
      LEVEL: "world",
      ONLINE_MODE: "TRUE",
      ENABLE_WHITELIST: "TRUE",
      ENFORCE_WHITELIST: "TRUE",
      REMOVE_OLD_MODS: "TRUE",
    });

    // Create payload carried HostConfig + a merged env.
    assert.ok(createPayloadSeen);
    const env = (createPayloadSeen as { Env: string[] }).Env;
    assert.ok(env.includes("VERSION=1.21.5"));
    assert.ok(env.includes("EULA=TRUE"));
    // The identity/access invariants are forced into the container env too.
    assert.ok(env.includes("ONLINE_MODE=TRUE"));
    assert.ok(env.includes("ENABLE_WHITELIST=TRUE"));
    assert.ok(env.includes("ENFORCE_WHITELIST=TRUE"));
    // HostConfig pass-through.
    const hostConfig = (createPayloadSeen as { HostConfig: Record<string, unknown> }).HostConfig;
    assert.deepEqual(hostConfig?.RestartPolicy, { Name: "unless-stopped" });
    assert.ok(renameTo);
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler runs managed-env hook after persisting LEVEL", async () => {
  const { db, cleanup } = withDb();
  try {
    const hookSeen: {
      value?: {
        previous: Record<string, string>;
        next: Record<string, string>;
        persisted: Record<string, string>;
      };
    } = {};
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
      onManagedEnvApplied: async (ctx, event) => {
        hookSeen.value = {
          previous: event.previous,
          next: event.next,
          persisted: getManagedEnv(ctx.db),
        };
      },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { reason: "world switch", envOverrides: { LEVEL: "new-world" } },
      { requestedByUserId: null, requestId: "req-recreate-level" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    const seen = hookSeen.value;
    assert.ok(seen);
    assert.deepEqual(seen.previous, {});
    assert.equal(seen.next.LEVEL, "new-world");
    assert.equal(seen.persisted.LEVEL, "new-world");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler swaps the JRE image for a modded loader and pulls it before stopping", async () => {
  const { db, cleanup } = withDb();
  try {
    const calls: string[] = [];
    const pulls: string[] = [];
    const localImages = new Set<string>(); // java21 absent until pulled
    let createPayloadSeen: Record<string, unknown> | null = null;
    const docker = makeFakeDocker({
      // Container is on a java25 image running Paper 1.21.1.
      async inspectRaw() {
        return makeRawInspect(["VERSION=1.21.1", "EULA=TRUE", "TYPE=PAPER"]);
      },
      // Target java21 image isn't local yet, so a pull is required.
      async imageExists(image) {
        return !image.includes("java21") || localImages.has(image);
      },
      async pull(image) {
        pulls.push(image);
        localImages.add(image);
      },
      async stop() {
        calls.push("stop");
      },
      async create(_name, payload) {
        calls.push("create");
        createPayloadSeen = payload;
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    // Switching to NeoForge (same version) needs Java 21, not java25.
    const r = exec.enqueue(
      "lifecycle.recreate",
      { reason: "loader switch", envOverrides: { TYPE: "NEOFORGE" } },
      { requestedByUserId: null, requestId: "req-jre" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");

    // Pulled the resolved java21 image, and did so BEFORE stopping the old one.
    assert.deepEqual(pulls, ["itzg/minecraft-server:java21"]);
    assert.ok(
      calls.indexOf("create") > calls.indexOf("stop"),
      "expected stop before create",
    );
    // The new container runs the swapped image.
    assert.ok(createPayloadSeen);
    assert.equal(
      (createPayloadSeen as { Image: string }).Image,
      "itzg/minecraft-server:java21",
    );
    const env = (createPayloadSeen as { Env: string[] }).Env;
    assert.ok(env.includes("TYPE=NEOFORGE"));
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler applies a Java override, persists it, but strips it from container env", async () => {
  const { db, cleanup } = withDb();
  try {
    let createPayloadSeen: Record<string, unknown> | null = null;
    const docker = makeFakeDocker({
      // Default fixture: Paper 1.21.4 on java25.
      async create(_name, payload) {
        createPayloadSeen = payload;
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { reason: "pin jre", envOverrides: { BEACON_JAVA_VERSION: "21" } },
      { requestedByUserId: null, requestId: "req-override" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");

    // The override forces the image even though Paper would tolerate java25.
    assert.ok(createPayloadSeen);
    assert.equal(
      (createPayloadSeen as { Image: string }).Image,
      "itzg/minecraft-server:java21",
    );
    // The pseudo-key is persisted in managed env (the active loadout's
    // last-applied cache), alongside the backfilled baseline (VERSION/MOTD/TYPE
    // captured from the live container, plus LEVEL) and Beacon's enforced
    // identity/access invariants...
    assert.deepEqual(getManagedEnv(db), {
      BEACON_JAVA_VERSION: "21",
      VERSION: "1.21.4",
      MOTD: "Welcome",
      TYPE: "PAPER",
      LEVEL: "world",
      ONLINE_MODE: "TRUE",
      ENABLE_WHITELIST: "TRUE",
      ENFORCE_WHITELIST: "TRUE",
      REMOVE_OLD_MODS: "TRUE",
    });
    // ...but never leaks into the container's env.
    const env = (createPayloadSeen as { Env: string[] }).Env;
    assert.ok(!env.some((e) => e.startsWith("BEACON_")));
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler rejects a malformed Java override", async () => {
  const { db, cleanup } = withDb();
  try {
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { BEACON_JAVA_VERSION: "nonsense" } },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /BEACON_JAVA_VERSION/);
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler rejects protected env keys", async () => {
  const { db, cleanup } = withDb();
  try {
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { RCON_PASSWORD: "leak-attempt" } },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /protected.*RCON_PASSWORD/);
    // Managed env is unchanged.
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler blocks known Minecraft version downgrades before touching containers", { skip: WINDOWS_DOWNGRADE_SKIP }, async () => {
  const { db, cleanup } = withDb();
  const world = withUnversionedWorld();
  try {
    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=26.1.2",
          "EULA=TRUE",
          "MOTD=Welcome",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async rename() {
        calls.push("rename");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { VERSION: "1.21.11" } },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /Unsafe Minecraft version downgrade/);
    assert.match(op?.errorMessage ?? "", /26\.1\.2/);
    assert.match(op?.errorMessage ?? "", /1\.21\.11/);
    assert.deepEqual(calls, []);
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    world.restore();
    cleanup();
  }
});

test("lifecycleRecreateHandler allows a downgrade when LEVEL targets a fresh world", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-fresh-world-downgrade-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    mkdirSync(join(dataDir, "world"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");

    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=26.1.2",
          "LEVEL=world",
          "EULA=TRUE",
          "MOTD=Welcome",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      {
        envOverrides: {
          VERSION: "1.21.1",
          LEVEL: "modded_121",
        },
      },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    assert.deepEqual(
      calls.filter((c) => c === "stop" || c === "create" || c === "start"),
      ["stop", "create", "start"],
    );
    assert.equal(getManagedEnv(db).VERSION, "1.21.1");
    assert.equal(getManagedEnv(db).LEVEL, "modded_121");
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler still blocks downgrades when target LEVEL exists on disk", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-existing-world-downgrade-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    mkdirSync(join(dataDir, "legacy"), { recursive: true });
    writeFileSync(join(dataDir, "legacy", "level.dat"), "x");

    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=26.1.2",
          "LEVEL=world",
          "EULA=TRUE",
          "MOTD=Welcome",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      {
        envOverrides: {
          VERSION: "1.21.1",
          LEVEL: "legacy",
        },
      },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /Unsafe Minecraft version downgrade/);
    assert.deepEqual(calls, []);
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler rolls back when create fails: old container is preserved", async () => {
  const { db, cleanup } = withDb();
  try {
    const calls: string[] = [];
    let renamedTo: string | null = null;
    const docker = makeFakeDocker({
      async stop() {
        calls.push("stop");
      },
      async rename(_name, newName) {
        calls.push(`rename:${newName}`);
        // Track the most recent rename target; rollback should rename
        // back to "minecraft".
        renamedTo = newName;
      },
      async create() {
        calls.push("create-fail");
        throw new Error("invalid Image: itzg/minecraft-server:bogus");
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { VERSION: "1.21.5" } },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /container create failed/);

    // Rollback: rename old back to "minecraft", then start it.
    assert.ok(calls.includes("create-fail"));
    const rollbackRename = calls.findLast?.((c) => c === "rename:minecraft");
    assert.equal(rollbackRename, "rename:minecraft");
    assert.ok(calls.includes("start"));
    // Final state of renamedTo should be "minecraft" (after the rollback rename).
    assert.equal(renamedTo, "minecraft");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler rolls back when the new container boots unhealthy: managed env is not persisted", async () => {
  const { db, cleanup } = withDb();
  try {
    const calls: string[] = [];
    const unhealthy: ContainerInspect = {
      id: "new-id",
      name: "minecraft",
      status: "running",
      state: "running",
      running: true,
      startedAt: "2026-05-18T04:18:46.000Z",
      health: "unhealthy",
      exitCode: 0,
      image: "itzg/minecraft-server:java25",
    };
    const docker = makeFakeDocker({
      async stop() {
        calls.push("stop");
      },
      async rename(_name, newName) {
        calls.push(`rename:${newName}`);
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
      async remove(name) {
        calls.push(`remove:${name}`);
      },
      async waitForHealthy() {
        return unhealthy;
      },
      async tailLogs() {
        return "Unable to find suitable version for Minecraft 26.1.2 NeoForge\n";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { TYPE: "NEOFORGE" } },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /unhealthy/);
    assert.match(op?.errorMessage ?? "", /rolled back/);

    // Rollback: tear down the broken new container, rename the old back
    // to "minecraft", and start it.
    assert.ok(calls.includes("remove:minecraft"));
    const rollbackRename = calls.findLast?.((c) => c === "rename:minecraft");
    assert.equal(rollbackRename, "rename:minecraft");
    assert.equal(calls.findLast?.((c) => c === "start"), "start");

    // The TYPE override must NOT be persisted: a failed switch that
    // stranded TYPE=NEOFORGE in the DB is exactly the stuck-loader bug.
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler allows an explicit downgrade bypass and rolls back when the server never answers", async () => {
  const { db, cleanup } = withDb();
  try {
    const calls: string[] = [];
    const stillBooting: ContainerInspect = {
      id: "new-id",
      name: "minecraft",
      status: "running",
      state: "running",
      running: true,
      startedAt: "2026-05-18T04:18:46.000Z",
      health: "starting",
      exitCode: 0,
      image: "itzg/minecraft-server:java25",
    };
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=26.1.2",
          "EULA=TRUE",
          "MOTD=Welcome",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async rename(_name, newName) {
        calls.push(`rename:${newName}`);
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
      async remove(name) {
        calls.push(`remove:${name}`);
      },
      async waitForHealthy() {
        return stillBooting;
      },
      async tailLogs() {
        return "Failed to load datapacks, can't proceed with server load";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: {
        ...idleServer,
        async ping() {
          throw new Error("server unavailable");
        },
      },
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      {
        envOverrides: { VERSION: "1.21.11" },
        allowUnsafeVersionDowngrade: true,
      },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /never answered/);
    assert.match(op?.errorMessage ?? "", /rolled back/);

    assert.ok(calls.includes("remove:minecraft"));
    const rollbackRename = calls.findLast?.((c) => c === "rename:minecraft");
    assert.equal(rollbackRename, "rename:minecraft");
    assert.equal(calls.findLast?.((c) => c === "start"), "start");
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler self-heals a too-old JRE: bumps the image and boots", async () => {
  const { db, cleanup } = withDb();
  try {
    const createdImages: string[] = [];
    const pulls: string[] = [];
    const removes: string[] = [];
    // Live container is on java21 (inherited from a NeoForge 1.21.1 loadout);
    // java25 isn't local yet, so the heal must pull it.
    const localImages = new Set<string>(["itzg/minecraft-server:java21"]);
    let healthCalls = 0;
    const exited: ContainerInspect = {
      id: "new-id",
      name: "minecraft",
      status: "exited",
      state: "exited",
      running: false,
      startedAt: "2026-06-13T02:07:00.000Z",
      health: "none",
      exitCode: 1,
      image: "itzg/minecraft-server:java21",
    };
    const healthy: ContainerInspect = {
      id: "new-id",
      name: "minecraft",
      status: "running",
      state: "running",
      running: true,
      startedAt: "2026-06-13T02:09:00.000Z",
      health: "healthy",
      exitCode: 0,
      image: "itzg/minecraft-server:java25",
    };
    const docker = makeFakeDocker({
      // Switching the cobblemon (NeoForge 1.21.1) container to a Paper
      // release past requiredJavaMajor's verified band, so only the boot log
      // can say which JRE it needs.
      async inspectRaw() {
        return makeRawInspect(
          ["VERSION=1.21.1", "EULA=TRUE", "MOTD=Welcome", "TYPE=NEOFORGE"],
          {},
          "itzg/minecraft-server:java21",
        );
      },
      async imageExists(image) {
        return localImages.has(image);
      },
      async pull(image) {
        pulls.push(image);
        localImages.add(image);
      },
      async create(_name, payload) {
        createdImages.push((payload as { Image: string }).Image);
        return "new-id";
      },
      async remove(name) {
        removes.push(name);
      },
      // itzg's boot script names the floor when the JRE is too old.
      async tailLogs() {
        return "Minecraft 26.1 and newer requires running the server with Java 25 or above.";
      },
      // First boot (java21) crash-exits; the retry (java25) comes up healthy.
      async waitForHealthy() {
        healthCalls += 1;
        return healthCalls === 1 ? exited : healthy;
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { reason: "activate Vanilla+", envOverrides: { TYPE: "PAPER", VERSION: "27.1" } },
      { requestedByUserId: null, requestId: "req-heal" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    // First attempt on the inherited java21, retry on the healed java25.
    assert.deepEqual(createdImages, [
      "itzg/minecraft-server:java21",
      "itzg/minecraft-server:java25",
    ]);
    // The version is in the unmapped band (no pull-before-stop), so the only
    // pull is the heal pulling java25.
    assert.deepEqual(pulls, ["itzg/minecraft-server:java25"]);
    // Bounded to a single retry.
    assert.equal(healthCalls, 2);
    // The failed first attempt was torn down before the retry.
    assert.ok(removes.includes("minecraft"));
    // Desired state committed only after the healed container verified.
    assert.equal(getManagedEnv(db).VERSION, "27.1");
    assert.equal(getManagedEnv(db).TYPE, "PAPER");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler moves a 26.x switch onto java25 before stopping the old container", async () => {
  const { db, cleanup } = withDb();
  try {
    const calls: string[] = [];
    const createdImages: string[] = [];
    const localImages = new Set<string>(["itzg/minecraft-server:java21"]);
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect(
          ["VERSION=1.21.1", "EULA=TRUE", "MOTD=Welcome", "TYPE=NEOFORGE"],
          {},
          "itzg/minecraft-server:java21",
        );
      },
      async imageExists(image) {
        return localImages.has(image);
      },
      async pull(image) {
        calls.push(`pull:${image}`);
        localImages.add(image);
      },
      async stop() {
        calls.push("stop");
      },
      async create(_name, payload) {
        createdImages.push((payload as { Image: string }).Image);
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { TYPE: "PAPER", VERSION: "26.2" } },
      { requestedByUserId: null, requestId: "req-26x-java" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    // Derived up front: one boot, straight onto java25, pulled while the old
    // server was still up.
    assert.deepEqual(createdImages, ["itzg/minecraft-server:java25"]);
    assert.ok(
      calls.indexOf("pull:itzg/minecraft-server:java25") < calls.indexOf("stop"),
      `expected pull before stop, got ${calls.join(", ")}`,
    );
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler self-heals once, then rolls back when the bumped image still fails", async () => {
  const { db, cleanup } = withDb();
  try {
    const createdImages: string[] = [];
    const pulls: string[] = [];
    const calls: string[] = [];
    const localImages = new Set<string>(["itzg/minecraft-server:java21"]);
    let healthCalls = 0;
    const exited: ContainerInspect = {
      id: "new-id",
      name: "minecraft",
      status: "exited",
      state: "exited",
      running: false,
      startedAt: "2026-06-13T02:07:00.000Z",
      health: "none",
      exitCode: 1,
      image: "itzg/minecraft-server:java21",
    };
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect(
          ["VERSION=1.21.1", "EULA=TRUE", "MOTD=Welcome", "TYPE=NEOFORGE"],
          {},
          "itzg/minecraft-server:java21",
        );
      },
      async imageExists(image) {
        return localImages.has(image);
      },
      async pull(image) {
        pulls.push(image);
        localImages.add(image);
      },
      async create(_name, payload) {
        createdImages.push((payload as { Image: string }).Image);
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
      async rename(_name, newName) {
        calls.push(`rename:${newName}`);
      },
      async remove(name) {
        calls.push(`remove:${name}`);
      },
      async tailLogs() {
        return "Minecraft 26.1 and newer requires running the server with Java 25 or above.";
      },
      // Both the inherited java21 boot AND the healed java25 boot crash-exit
      // (the heal target is right but something else is broken).
      async waitForHealthy() {
        healthCalls += 1;
        return exited;
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { TYPE: "PAPER", VERSION: "27.1" } },
      { requestedByUserId: null, requestId: "req-heal-fail" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /exited/);
    assert.match(op?.errorMessage ?? "", /rolled back/);
    // It DID retry on the healed image — exactly once, no loop.
    assert.deepEqual(createdImages, [
      "itzg/minecraft-server:java21",
      "itzg/minecraft-server:java25",
    ]);
    assert.deepEqual(pulls, ["itzg/minecraft-server:java25"]);
    assert.equal(healthCalls, 2);
    // Rolled back to the previous container: restore the parked name + start.
    assert.ok(calls.includes("remove:minecraft"));
    assert.equal(calls.findLast?.((c) => c === "rename:minecraft"), "rename:minecraft");
    assert.equal(calls.findLast?.((c) => c === "start"), "start");
    // A failed switch must not strand the desired env in the DB.
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler does NOT self-heal when an explicit Java override is pinned", async () => {
  const { db, cleanup } = withDb();
  try {
    const createdImages: string[] = [];
    const pulls: string[] = [];
    const calls: string[] = [];
    let healthCalls = 0;
    const exited: ContainerInspect = {
      id: "new-id",
      name: "minecraft",
      status: "exited",
      state: "exited",
      running: false,
      startedAt: "2026-06-13T02:07:00.000Z",
      health: "none",
      exitCode: 1,
      image: "itzg/minecraft-server:java21",
    };
    const docker = makeFakeDocker({
      // Default fixture is Paper 1.21.4; the operator pins Java 21 explicitly.
      async imageExists() {
        return true;
      },
      async pull(image) {
        pulls.push(image);
      },
      async create(_name, payload) {
        createdImages.push((payload as { Image: string }).Image);
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
      async rename(_name, newName) {
        calls.push(`rename:${newName}`);
      },
      async remove(name) {
        calls.push(`remove:${name}`);
      },
      // The pinned java21 can't run this build, and the log says so — but the
      // pin is the operator's explicit intent, so we must not override it.
      async tailLogs() {
        return "Minecraft 26.1 and newer requires running the server with Java 25 or above.";
      },
      async waitForHealthy() {
        healthCalls += 1;
        return exited;
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { BEACON_JAVA_VERSION: "21" } },
      { requestedByUserId: null, requestId: "req-pin" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /rolled back/);
    // The pin is respected: single boot attempt on java21, never bumped to 25.
    assert.deepEqual(createdImages, ["itzg/minecraft-server:java21"]);
    assert.equal(healthCalls, 1);
    assert.ok(!pulls.some((p) => p.includes("java25")));
    // Rolled back cleanly to the previous container; failed pin not stranded.
    assert.ok(calls.includes("remove:minecraft"));
    assert.equal(calls.findLast?.((c) => c === "rename:minecraft"), "rename:minecraft");
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    cleanup();
  }
});

// ---- Loadouts as the source of truth (the terraform inversion) ----

// Seed an active loadout + a matching managed-env cache so a recreate derives
// from it. Returns the loadout id.
function seedActiveLoadout(
  db: DB,
  input: {
    id: string;
    env: Record<string, string>;
    worldName?: string;
    modsEnv?: string;
  },
  applied?: Record<string, string>,
): string {
  saveLoadout(
    db,
    {
      name: input.id,
      description: null,
      worldName: input.worldName ?? "world",
      env: input.env,
      modsEnv: input.modsEnv ?? "",
      createdByUserId: null,
    },
    { id: () => input.id, now: () => 1 },
  );
  setActiveLoadoutId(db, input.id);
  if (applied) {
    // Mirror the last-applied cache so loadoutActivationPatch doesn't clear keys.
    setManagedEnv(db, applied);
  }
  return input.id;
}

test("lifecycleRecreateHandler writes a server-config edit through to the active loadout", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(db, {
      id: "lo_active",
      env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "normal", MOTD: "Hi" },
    });
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { DIFFICULTY: "hard" } },
      { requestedByUserId: null, requestId: "req-edit" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    // The edit is folded into the active loadout (write-through), not applied
    // out-of-band: the loadout is the source of truth.
    const loadout = getLoadout(db, "lo_active");
    assert.equal(loadout?.env.DIFFICULTY, "hard");
    assert.equal(loadout?.env.MOTD, "Hi");
    // Pointer unchanged; managed-env cache reflects the loadout-derived state.
    assert.equal(getActiveLoadoutId(db), "lo_active");
    assert.equal(getManagedEnv(db).DIFFICULTY, "hard");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler reconcileToAppliedEnv re-applies the cache, re-stamps the label, and leaves declared state alone", async () => {
  const { db, cleanup } = withDb();
  try {
    // The active loadout carries an UN-APPLIED edit (MOTD=Edited); the
    // last-applied cache is the real running config (MOTD=Survival, FABRIC).
    seedActiveLoadout(
      db,
      {
        id: "lo",
        env: { TYPE: "FABRIC", VERSION: "1.21.4", MOTD: "Edited" },
      },
      {
        TYPE: "FABRIC",
        VERSION: "1.21.4",
        MOTD: "Survival",
        LEVEL: "world",
        ONLINE_MODE: "TRUE",
        ENABLE_WHITELIST: "TRUE",
        ENFORCE_WHITELIST: "TRUE",
      },
    );

    // The live container was reverted out of band (a compose `up` from the
    // stale .env): Paper, default MOTD, and crucially NO managed label.
    let createPayloadSeen: Record<string, unknown> | null = null;
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "TYPE=PAPER",
          "VERSION=1.21.4",
          "MOTD=Minecraft Server",
          "EULA=TRUE",
        ]);
      },
      async create(_name, payload) {
        createPayloadSeen = payload;
        return "healed-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { reconcileToAppliedEnv: true, envOverrides: {}, reason: "self-heal" },
      { requestedByUserId: null, requestId: "req-heal" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    assert.ok(createPayloadSeen, "a drifted container must be recreated");
    const env = (createPayloadSeen as { Env: string[] }).Env;
    // Converged back to the LAST-APPLIED state…
    assert.ok(env.includes("TYPE=FABRIC"));
    assert.ok(env.includes("MOTD=Survival"));
    // …never the live revert, and never the un-applied loadout edit.
    assert.ok(!env.includes("TYPE=PAPER"));
    assert.ok(!env.includes("MOTD=Minecraft Server"));
    assert.ok(!env.includes("MOTD=Edited"));
    // The managed label is re-stamped, so the next `docker compose up` stops
    // reverting it — breaking the self-perpetuating loop.
    const labels = (createPayloadSeen as { Labels: Record<string, string> })
      .Labels;
    assert.equal(labels["sh.beacon.managed"], "true");

    // Declared state is untouched: the pointer hasn't moved, the un-applied
    // edit survives in the loadout, and the applied cache is unchanged.
    assert.equal(getActiveLoadoutId(db), "lo");
    assert.equal(getLoadout(db, "lo")?.env.MOTD, "Edited");
    assert.equal(getManagedEnv(db).MOTD, "Survival");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler reconcileToAppliedEnv re-stamps a lost label even when the env already matches", async () => {
  const { db, cleanup } = withDb();
  try {
    // The container was recreated out of band (compose) with the SAME env but
    // no managed label — an image-only loadout, a modConfig-only loadout, or
    // one matching the .env seed. Env drift is empty, so the no-op gate would
    // normally skip; but leaving it unlabeled lets the next plain `up` revert
    // it, so the reconcile must recreate purely to re-stamp the label.
    const liveEnv = [
      "TYPE=PAPER",
      "VERSION=1.21.4",
      "DIFFICULTY=normal",
      "MOTD=Welcome",
      "LEVEL=world",
      "EULA=TRUE",
      "ONLINE_MODE=TRUE",
      "ENABLE_WHITELIST=TRUE",
      "ENFORCE_WHITELIST=TRUE",
      "REMOVE_OLD_MODS=TRUE",
    ];
    seedActiveLoadout(
      db,
      {
        id: "lo_relabel",
        env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "normal", MOTD: "Welcome" },
      },
      {
        TYPE: "PAPER",
        VERSION: "1.21.4",
        DIFFICULTY: "normal",
        MOTD: "Welcome",
        LEVEL: "world",
        ONLINE_MODE: "TRUE",
        ENABLE_WHITELIST: "TRUE",
        ENFORCE_WHITELIST: "TRUE",
      },
    );
    const calls: string[] = [];
    let createPayloadSeen: Record<string, unknown> | null = null;
    const docker = makeFakeDocker({
      async inspectRaw() {
        // makeRawInspect labels are { compose.project } only — no managed label.
        return makeRawInspect(liveEnv);
      },
      async stop() {
        calls.push("stop");
      },
      async create(_name, payload) {
        calls.push("create");
        createPayloadSeen = payload;
        return "relabeled-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { reconcileToAppliedEnv: true, envOverrides: {}, reason: "self-heal" },
      { requestedByUserId: null, requestId: "req-relabel" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    // It did NOT no-op: the container was recreated to stamp the label.
    assert.ok(calls.includes("create"));
    assert.ok(createPayloadSeen);
    const labels = (createPayloadSeen as { Labels: Record<string, string> }).Labels;
    assert.equal(labels["sh.beacon.managed"], "true");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler invalidates the live-container-env cache so a fresh apply doesn't read as drift", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(db, {
      id: "lo_inval",
      env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "normal" },
    });
    // Prime the live-env cache with the PRE-apply snapshot — what a background
    // poller (the metrics sampler runs every ~5s) would have cached just before
    // the operator hit Apply.
    invalidateLiveContainerEnvCache();
    await getLiveContainerEnv(async () => ({ DIFFICULTY: "normal" }));

    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { DIFFICULTY: "hard" } },
      { requestedByUserId: null, requestId: "req-inval" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();
    assert.equal(getOperation(db, r.id)?.status, "succeeded");

    // The recreate's commit dropped the stale cache, so the next read
    // re-inspects (here, the post-apply env) instead of returning the pre-apply
    // snapshot. Without the invalidation this would still report DIFFICULTY=
    // normal — the value the apply just changed — i.e. phantom out-of-band
    // drift right after a successful apply.
    const fresh = await getLiveContainerEnv(async () => ({ DIFFICULTY: "hard" }));
    assert.equal(fresh.DIFFICULTY, "hard");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler skips the recreate when the desired env already matches live", async () => {
  const { db, cleanup } = withDb();
  try {
    // The loadout + managed cache + live container all agree, so there's
    // nothing to apply: a no-op edit must not disconnect players.
    const liveEnv = [
      "TYPE=PAPER",
      "VERSION=1.21.4",
      "DIFFICULTY=normal",
      "MOTD=Welcome",
      "LEVEL=world",
      "EULA=TRUE",
      "ONLINE_MODE=TRUE",
      "ENABLE_WHITELIST=TRUE",
      "ENFORCE_WHITELIST=TRUE",
      // The mod-hygiene invariant is pinned on every recreate, so a synced
      // container already has it — otherwise the no-op gate would see a diff.
      "REMOVE_OLD_MODS=TRUE",
      // Smart-sleep runtime policy is also materialized at the recreate
      // chokepoint. A genuinely synced container carries the shared timeout
      // and the disabled compatibility fallback configuration.
      "PAUSE_WHEN_EMPTY_SECONDS=60",
      "ENABLE_AUTOPAUSE=FALSE",
      "AUTOPAUSE_TIMEOUT_EST=60",
      "AUTOPAUSE_TIMEOUT_INIT=60",
      "AUTOPAUSE_TIMEOUT_KN=5",
      "AUTOPAUSE_PERIOD=2",
      "AUTOPAUSE_KNOCK_INTERFACE=eth0",
    ];
    seedActiveLoadout(
      db,
      {
        id: "lo_sync",
        env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "normal", MOTD: "Welcome" },
      },
      {
        TYPE: "PAPER",
        VERSION: "1.21.4",
        DIFFICULTY: "normal",
        MOTD: "Welcome",
        LEVEL: "world",
        ONLINE_MODE: "TRUE",
        ENABLE_WHITELIST: "TRUE",
        ENFORCE_WHITELIST: "TRUE",
      },
    );
    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect(liveEnv);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: {} },
      { requestedByUserId: null, requestId: "req-noop" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    // The destructive dance never ran.
    assert.deepEqual(calls, []);
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler recreates when only the Minecraft memory cap is stale", async () => {
  const { db, cleanup } = withDb();
  try {
    const liveEnv = [
      "TYPE=PAPER",
      "VERSION=1.21.4",
      "MEMORY=8G",
      "MAX_MEMORY=12G",
      "LEVEL=world",
      "EULA=TRUE",
      "ONLINE_MODE=TRUE",
      "ENABLE_WHITELIST=TRUE",
      "ENFORCE_WHITELIST=TRUE",
      "REMOVE_OLD_MODS=TRUE",
    ];
    seedActiveLoadout(
      db,
      {
        id: "lo_memory",
        env: { TYPE: "PAPER", VERSION: "1.21.4", MEMORY: "8G", MAX_MEMORY: "12G" },
      },
      {
        TYPE: "PAPER",
        VERSION: "1.21.4",
        MEMORY: "8G",
        MAX_MEMORY: "12G",
        LEVEL: "world",
        ONLINE_MODE: "TRUE",
        ENABLE_WHITELIST: "TRUE",
        ENFORCE_WHITELIST: "TRUE",
        REMOVE_OLD_MODS: "TRUE",
      },
    );

    const calls: string[] = [];
    let createPayloadSeen: Record<string, unknown> | null = null;
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect(liveEnv, { Memory: mib(12 * 1024) });
      },
      async stop() {
        calls.push("stop");
      },
      async create(_name, payload) {
        calls.push("create");
        createPayloadSeen = payload;
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: {} },
      { requestedByUserId: null, requestId: "req-memory-cap" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    assert.deepEqual(calls, ["stop", "create"]);
    assert.ok(createPayloadSeen);
    const hostConfig = (createPayloadSeen as { HostConfig: Record<string, unknown> }).HostConfig;
    assert.equal(hostConfig.Memory, mib(18 * 1024));
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler activateLoadoutId derives from the target and moves the pointer on success", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(
      db,
      { id: "lo_a", env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "easy" } },
      { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "easy" },
    );
    // A second, not-yet-active loadout to switch to.
    saveLoadout(
      db,
      {
        name: "lo_b",
        description: null,
        worldName: "world",
        env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "hard" },
        modsEnv: "",
        createdByUserId: null,
      },
      { id: () => "lo_b", now: () => 2 },
    );
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { activateLoadoutId: "lo_b", envOverrides: {} },
      { requestedByUserId: null, requestId: "req-activate" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    // Pointer moved to the target; its env drove the recreate; it was not
    // mutated (no write-through on an activate).
    assert.equal(getActiveLoadoutId(db), "lo_b");
    assert.equal(getLoadout(db, "lo_b")?.env.DIFFICULTY, "hard");
    assert.equal(getManagedEnv(db).DIFFICULTY, "hard");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler does NOT move the pointer when an activate boots unhealthy", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(
      db,
      { id: "lo_a", env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "easy" } },
      { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "easy" },
    );
    saveLoadout(
      db,
      {
        name: "lo_b",
        description: null,
        worldName: "world",
        env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "hard" },
        modsEnv: "",
        createdByUserId: null,
      },
      { id: () => "lo_b", now: () => 2 },
    );
    const unhealthy: ContainerInspect = {
      id: "new-id",
      name: "minecraft",
      status: "running",
      state: "running",
      running: true,
      startedAt: "2026-05-13T10:00:00.000Z",
      health: "unhealthy",
      exitCode: 0,
      image: "itzg/minecraft-server:java25",
    };
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker({
        async waitForHealthy() {
          return unhealthy;
        },
      }),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { activateLoadoutId: "lo_b", envOverrides: {} },
      { requestedByUserId: null, requestId: "req-activate-fail" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "failed");
    // Late-persist invariant: a failed apply changes no db state — the pointer
    // stays on the old loadout, not the one we tried (and failed) to activate.
    assert.equal(getActiveLoadoutId(db), "lo_a");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler does NOT write the edit through when the recreate fails", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(
      db,
      { id: "lo_active", env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "normal" } },
      { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "normal" },
    );
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker({
        async create() {
          throw new Error("disk full");
        },
      }),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { DIFFICULTY: "hard" } },
      { requestedByUserId: null, requestId: "req-edit-fail" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "failed");
    // The edit must NOT be persisted: a failed recreate leaves the loadout
    // exactly as it was, so the next recreate doesn't re-boot the bad value.
    assert.equal(getLoadout(db, "lo_active")?.env.DIFFICULTY, "normal");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler bypassLoadout applies the env authoritatively without touching the loadout", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(
      db,
      { id: "lo_active", env: { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "normal" } },
      { TYPE: "PAPER", VERSION: "1.21.4", DIFFICULTY: "normal" },
    );
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      {
        bypassLoadout: true,
        envOverrides: { MEMORY: "6G" },
      },
      { requestedByUserId: null, requestId: "req-bypass" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    // bypassLoadout (snapshot restore): the loadout is NOT mutated...
    const loadout = getLoadout(db, "lo_active");
    assert.equal("MEMORY" in (loadout?.env ?? {}), false);
    // ...but the authoritative env is applied to the managed cache.
    assert.equal(getManagedEnv(db).MEMORY, "6G");
  } finally {
    cleanup();
  }
});

// ---- Full env derivation (declared state, never inherited) ----

test("lifecycleRecreateHandler clearing a setting removes the env var from the new container", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(
      db,
      { id: "lo_active", env: { TYPE: "PAPER", VERSION: "1.21.4", MOTD: "Welcome" } },
      { TYPE: "PAPER", VERSION: "1.21.4", MOTD: "Welcome" },
    );
    let createdEnv: string[] | null = null;
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "TYPE=PAPER",
          "VERSION=1.21.4",
          "MOTD=Welcome",
          "EULA=TRUE",
          "PATH=/usr/local/bin",
        ]);
      },
      async create(_name, payload) {
        createdEnv = (payload as { Env?: string[] }).Env ?? null;
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { MOTD: "" } },
      { requestedByUserId: null, requestId: "req-clear" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    // The recreate must actually run: removal-only changes used to slip
    // through the no-op gate (the merge could never delete a key, so the
    // desired env always matched live).
    assert.ok(createdEnv, "expected a container create");
    const env = envArrayToMap(createdEnv!);
    assert.equal("MOTD" in env, false);
    // Unmanaged + protected env still carries forward.
    assert.equal(env.PATH, "/usr/local/bin");
    assert.equal(env.EULA, "TRUE");
    // Declared state agrees everywhere: loadout + cache dropped the key too.
    assert.equal("MOTD" in (getLoadout(db, "lo_active")?.env ?? {}), false);
    assert.equal("MOTD" in getManagedEnv(db), false);
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler loadout switch removes keys the new loadout doesn't declare", async () => {
  const { db, cleanup } = withDb();
  try {
    // The previously-applied loadout pinned JVM_OPTS; the target doesn't.
    seedActiveLoadout(
      db,
      {
        id: "lo_modded",
        env: { TYPE: "FABRIC", VERSION: "1.21.4", JVM_OPTS: "-XX:+UseZGC" },
      },
      { TYPE: "FABRIC", VERSION: "1.21.4", JVM_OPTS: "-XX:+UseZGC" },
    );
    saveLoadout(
      db,
      {
        name: "vanilla",
        description: null,
        worldName: "world",
        env: { TYPE: "VANILLA", VERSION: "1.21.4" },
        modsEnv: "",
        createdByUserId: null,
      },
      { id: () => "lo_vanilla", now: () => 2 },
    );
    let createdEnv: string[] | null = null;
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "TYPE=FABRIC",
          "VERSION=1.21.4",
          "JVM_OPTS=-XX:+UseZGC",
          "EULA=TRUE",
        ]);
      },
      async create(_name, payload) {
        createdEnv = (payload as { Env?: string[] }).Env ?? null;
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { activateLoadoutId: "lo_vanilla" },
      { requestedByUserId: null, requestId: "req-switch" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    assert.ok(createdEnv, "expected a container create");
    const env = envArrayToMap(createdEnv!);
    // A loadout swap is a true replace: the old loadout's keys don't bleed in.
    assert.equal("JVM_OPTS" in env, false);
    assert.equal(env.TYPE, "VANILLA");
    assert.equal(getActiveLoadoutId(db), "lo_vanilla");
    assert.equal("JVM_OPTS" in getManagedEnv(db), false);
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler drops stale world-generation env on a world switch", async () => {
  const { db, cleanup } = withDb();
  try {
    // A previous staged-world activation left SEED/LEVEL_TYPE in the cache and
    // the container. Switching worlds must not carry them into the recreate
    // that could generate the next world.
    seedActiveLoadout(
      db,
      { id: "lo_active", env: { TYPE: "PAPER", VERSION: "1.21.4" }, worldName: "alpha" },
      {
        TYPE: "PAPER",
        VERSION: "1.21.4",
        LEVEL: "alpha",
        SEED: "123",
        LEVEL_TYPE: "FLAT",
      },
    );
    let createdEnv: string[] | null = null;
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "TYPE=PAPER",
          "VERSION=1.21.4",
          "LEVEL=alpha",
          "SEED=123",
          "LEVEL_TYPE=FLAT",
          "EULA=TRUE",
        ]);
      },
      async create(_name, payload) {
        createdEnv = (payload as { Env?: string[] }).Env ?? null;
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { LEVEL: "beta" } },
      { requestedByUserId: null, requestId: "req-world" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    assert.ok(createdEnv, "expected a container create");
    const env = envArrayToMap(createdEnv!);
    assert.equal(env.LEVEL, "beta");
    // World A's generation params don't follow world B around.
    assert.equal("SEED" in env, false);
    assert.equal("LEVEL_TYPE" in env, false);
    assert.equal("SEED" in getManagedEnv(db), false);
    assert.equal("LEVEL_TYPE" in getManagedEnv(db), false);
  } finally {
    cleanup();
  }
});

// ---- Materializing a missing container from the stored host profile ----

function notFoundError(): Error {
  const err = new Error("GET /containers/minecraft/json → 404 (container missing?)");
  err.name = "DockerNotFoundError";
  return err;
}

test("lifecycleRecreateHandler captures the container host profile on every recreate", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(
      db,
      { id: "lo_active", env: { TYPE: "PAPER", VERSION: "1.21.4" } },
      { TYPE: "PAPER", VERSION: "1.21.4" },
    );
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker({
        async inspectRaw() {
          return makeRawInspect([
            "TYPE=PAPER",
            "VERSION=1.21.4",
            "EULA=TRUE",
            "RCON_PASSWORD=secret",
            "PATH=/usr/bin",
          ]);
        },
      }),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { MOTD: "hi" } },
      { requestedByUserId: null, requestId: "req-profile" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    const profile = getContainerHostProfile(db);
    assert.ok(profile, "expected a stored host profile");
    // The base env keeps the compose control plane + OS env, never the
    // managed-namespace values (those derive from declared state).
    assert.ok(profile!.baseEnv.includes("EULA=TRUE"));
    assert.ok(profile!.baseEnv.includes("RCON_PASSWORD=secret"));
    assert.ok(profile!.baseEnv.includes("PATH=/usr/bin"));
    assert.equal(profile!.baseEnv.some((e) => e.startsWith("TYPE=")), false);
    assert.equal(profile!.image, "itzg/minecraft-server:java25");
    assert.ok(profile!.hostConfig.PortBindings);
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler materializes a missing container from the profile", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(
      db,
      { id: "lo_active", env: { TYPE: "PAPER", VERSION: "1.21.4", MOTD: "Hi" } },
      { TYPE: "PAPER", VERSION: "1.21.4", MOTD: "Hi" },
    );
    setContainerHostProfile(db, {
      image: "itzg/minecraft-server:java25",
      baseEnv: ["EULA=TRUE", "RCON_PASSWORD=secret", "ENABLE_RCON=true"],
      labels: { "com.docker.compose.project": "mc" },
      hostConfig: {
        RestartPolicy: { Name: "unless-stopped" },
        Binds: ["./data:/data"],
        PortBindings: { "25565/tcp": [{ HostPort: "25565" }] },
      },
      networks: { mc_default: { Aliases: ["minecraft"] } },
      healthcheck: null,
      capturedAt: 1,
    });

    const calls: string[] = [];
    let createdEnv: string[] | null = null;
    let createdPayload: Record<string, unknown> | null = null;
    const docker = makeFakeDocker({
      async inspectRaw() {
        throw notFoundError();
      },
      async stop() {
        calls.push("stop");
      },
      async rename() {
        calls.push("rename");
      },
      async create(_name, payload) {
        calls.push("create");
        createdPayload = payload as Record<string, unknown>;
        createdEnv = (payload as { Env?: string[] }).Env ?? null;
        return "materialized-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: {} },
      { requestedByUserId: null, requestId: "req-materialize" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    // No old container: nothing stopped or renamed, just create + start.
    assert.deepEqual(calls, ["create", "start"]);
    assert.ok(createdEnv, "expected a container create");
    const env = envArrayToMap(createdEnv!);
    // Declared state supplies the managed values; the profile supplies the
    // compose control plane.
    assert.equal(env.TYPE, "PAPER");
    assert.equal(env.MOTD, "Hi");
    assert.equal(env.EULA, "TRUE");
    assert.equal(env.RCON_PASSWORD, "secret");
    // The host shape (ports/mounts) came from the profile.
    const hostConfig = (
      createdPayload as { HostConfig?: Record<string, unknown> } | null
    )?.HostConfig;
    assert.ok(hostConfig?.PortBindings);
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler fails clearly when the container is missing and no profile exists", async () => {
  const { db, cleanup } = withDb();
  try {
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker({
        async inspectRaw() {
          throw notFoundError();
        },
      }),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { MOTD: "hi" } },
      { requestedByUserId: null, requestId: "req-no-profile" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /no stored container profile/);
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler snapshots the applied loadout for player surfaces", async () => {
  const { db, cleanup } = withDb();
  try {
    seedActiveLoadout(
      db,
      { id: "lo_active", env: { TYPE: "PAPER", VERSION: "1.21.4", MOTD: "Hi" } },
      { TYPE: "PAPER", VERSION: "1.21.4", MOTD: "Hi" },
    );
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { MOTD: "Hello" } },
      { requestedByUserId: null, requestId: "req-snap" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    // The snapshot reflects the state this apply reconciled to — including
    // the write-through edit.
    const applied = getAppliedLoadout(db);
    assert.equal(applied?.id, "lo_active");
    assert.equal(applied?.env.MOTD, "Hello");

    // A bypassing apply (snapshot restore) must NOT move the snapshot: the
    // loadout wasn't applied, so it keeps describing what players can join.
    const r2 = exec.enqueue(
      "lifecycle.recreate",
      { bypassLoadout: true, envOverrides: { MOTD: "Restored" } },
      { requestedByUserId: null, requestId: "req-snap-bypass" },
    );
    if (r2.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();
    assert.equal(getOperation(db, r2.id)?.status, "succeeded");
    assert.equal(getAppliedLoadout(db)?.env.MOTD, "Hello");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler resets abandoned server.properties keys to vanilla defaults", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-props-reset-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    writeFileSync(
      join(dataDir, "server.properties"),
      ["#props", "view-distance=12", "difficulty=hard"].join("\n"),
    );
    seedActiveLoadout(
      db,
      {
        id: "lo_active",
        env: {
          TYPE: "PAPER",
          VERSION: "1.21.4",
          VIEW_DISTANCE: "12",
          DIFFICULTY: "hard",
        },
      },
      { TYPE: "PAPER", VERSION: "1.21.4", VIEW_DISTANCE: "12", DIFFICULTY: "hard" },
    );
    // The previous apply managed both properties.
    setAppliedPropertiesLedger(db, ["view-distance", "difficulty"]);

    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "TYPE=PAPER",
          "VERSION=1.21.4",
          "VIEW_DISTANCE=12",
          "DIFFICULTY=hard",
          "EULA=TRUE",
        ]);
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    // Clear VIEW_DISTANCE: its env key leaves the declared set, so the file
    // value must reset to the vanilla default (10) during the stopped window.
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { VIEW_DISTANCE: "" } },
      { requestedByUserId: null, requestId: "req-props" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    const text = readFileSync(join(dataDir, "server.properties"), "utf8");
    assert.match(text, /view-distance=10/);
    // Still-declared properties are untouched (itzg re-applies them).
    assert.match(text, /difficulty=hard/);
    // The ledger now tracks what the declared env manages (difficulty plus
    // the always-declared LEVEL/enforced keys) — and no longer view-distance.
    const ledger = getAppliedPropertiesLedger(db);
    assert.ok(ledger.includes("difficulty"));
    assert.equal(ledger.includes("view-distance"), false);
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler self-heals missing TYPE/VERSION pins from live state", async () => {
  const { db, cleanup } = withDb();
  try {
    // Legacy loadout saved before the editor materialised pins: no TYPE or
    // VERSION. Under derivation it must adopt the live values (and write them
    // through) rather than booting itzg defaults.
    seedActiveLoadout(
      db,
      { id: "lo_legacy", env: { DIFFICULTY: "hard" } },
      { DIFFICULTY: "hard" },
    );
    let createdEnv: string[] | null = null;
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "TYPE=PAPER",
          "VERSION=1.21.4",
          "DIFFICULTY=hard",
          "EULA=TRUE",
        ]);
      },
      async create(_name, payload) {
        createdEnv = (payload as { Env?: string[] }).Env ?? null;
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { MOTD: "hello" } },
      { requestedByUserId: null, requestId: "req-heal" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    assert.ok(createdEnv, "expected a container create");
    const env = envArrayToMap(createdEnv!);
    assert.equal(env.TYPE, "PAPER");
    assert.equal(env.VERSION, "1.21.4");
    // The pins are written through to the loadout, so it is complete from
    // here on.
    const healed = getLoadout(db, "lo_legacy");
    assert.equal(healed?.env.TYPE, "PAPER");
    assert.equal(healed?.env.VERSION, "1.21.4");
  } finally {
    cleanup();
  }
});

test("lifecycleRecreateHandler downgrade guard reads the active loadout's VERSION on a plain edit", { skip: WINDOWS_DOWNGRADE_SKIP }, async () => {
  const { db, cleanup } = withDb();
  const world = withUnversionedWorld();
  try {
    // The loadout's pinned VERSION is below the live container's: editing an
    // unrelated key still re-applies the loadout's version (the desired state),
    // so the downgrade guard fires. Deliberate under the terraform model.
    seedActiveLoadout(
      db,
      { id: "lo_old", env: { TYPE: "PAPER", VERSION: "1.20.1", DIFFICULTY: "normal" } },
      { TYPE: "PAPER", VERSION: "1.20.1", DIFFICULTY: "normal" },
    );
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { MOTD: "edited" } },
      { requestedByUserId: null, requestId: "req-downgrade" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /downgrade/i);
  } finally {
    world.restore();
    cleanup();
  }
});

// ---- Loader world-format guard ----

test("assessLoaderWorldCompat: a same-family switch is never cross-format", async () => {
  const r = await assessLoaderWorldCompat({
    fromLoader: getLoaderById("paper")!,
    toLoader: getLoaderById("purpur")!,
    targetWorld: "world",
    dataDir: join(tmpdir(), "definitely-not-a-real-data-dir"),
  });
  assert.equal(r.kind, "none");
});

test("assessLoaderWorldCompat: cross-format onto a not-yet-generated world is allowed", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-loader-compat-fresh-"));
  try {
    const r = await assessLoaderWorldCompat({
      fromLoader: getLoaderById("paper")!,
      toLoader: getLoaderById("fabric")!,
      targetWorld: "world", // no level.dat on disk yet
      dataDir,
    });
    assert.equal(r.kind, "allowed");
  } finally {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("assessLoaderWorldCompat: cross-format onto an existing world is blocked", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-loader-compat-existing-"));
  try {
    mkdirSync(join(dataDir, "world"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");
    const r = await assessLoaderWorldCompat({
      fromLoader: getLoaderById("paper")!,
      toLoader: getLoaderById("fabric")!,
      targetWorld: "world",
      dataDir,
    });
    assert.equal(r.kind, "blocked");
    if (r.kind === "blocked") {
      assert.match(r.warning, /Unsafe loader switch/);
      assert.match(r.warning, /Overworld settings missing/);
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("assessLoaderWorldCompat: the supported vanilla→Bukkit direction is never blocked", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-loader-compat-supported-"));
  try {
    mkdirSync(join(dataDir, "world"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");
    // Paper reads a vanilla/mod world and converts it on first boot, so even
    // with the world populated on disk this must not be blocked.
    for (const from of ["fabric", "vanilla", "neoforge"] as const) {
      const r = await assessLoaderWorldCompat({
        fromLoader: getLoaderById(from)!,
        toLoader: getLoaderById("paper")!,
        targetWorld: "world",
        dataDir,
      });
      assert.equal(r.kind, "none", `${from} → paper`);
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("lifecycleRecreateHandler blocks a cross-format loader switch onto an existing world", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-loader-switch-block-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    mkdirSync(join(dataDir, "world"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");

    const calls: string[] = [];
    const docker = makeFakeDocker({
      // Live container is Paper (Bukkit family) on the populated world.
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=1.21.4",
          "LEVEL=world",
          "EULA=TRUE",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { reason: "loader switch", envOverrides: { TYPE: "FABRIC" } },
      { requestedByUserId: null, requestId: "req-loader-block" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.match(op?.errorMessage ?? "", /Unsafe loader switch/);
    // Rejected before touching Docker or persisting any state.
    assert.deepEqual(calls, []);
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler allows a cross-format loader switch with the bypass flag", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-loader-switch-bypass-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    mkdirSync(join(dataDir, "world"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");

    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=1.21.4",
          "LEVEL=world",
          "EULA=TRUE",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { TYPE: "FABRIC" }, allowCrossFormatLoaderSwitch: true },
      { requestedByUserId: null, requestId: "req-loader-bypass" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    assert.deepEqual(
      calls.filter((c) => c === "stop" || c === "create" || c === "start"),
      ["stop", "create", "start"],
    );
    assert.equal(getManagedEnv(db).TYPE, "FABRIC");
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler allows a same-family loader switch on an existing world", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-loader-switch-same-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    mkdirSync(join(dataDir, "world"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");

    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=1.21.4",
          "LEVEL=world",
          "EULA=TRUE",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    // Paper → Purpur stays inside the Bukkit family: the world is reused.
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { TYPE: "PURPUR" } },
      { requestedByUserId: null, requestId: "req-loader-same" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    assert.ok(calls.includes("create"));
    assert.equal(getManagedEnv(db).TYPE, "PURPUR");
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler allows the supported vanilla→Bukkit conversion on an existing world", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-loader-switch-supported-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    mkdirSync(join(dataDir, "world"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");

    const calls: string[] = [];
    const docker = makeFakeDocker({
      // Live container is Fabric (vanilla family) on the populated world.
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=1.21.4",
          "LEVEL=world",
          "EULA=TRUE",
          "TYPE=FABRIC",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    // Fabric → Paper: a supported conversion, allowed WITHOUT the bypass flag
    // (this is the loadout-apply path the review flagged).
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { TYPE: "PAPER" } },
      { requestedByUserId: null, requestId: "req-loader-supported" },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    assert.equal(getOperation(db, r.id)?.status, "succeeded");
    assert.ok(calls.includes("create"));
    assert.equal(getManagedEnv(db).TYPE, "PAPER");
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("recreatePayload preserves HostConfig + Image but swaps Env", () => {
  const raw: ContainerRawInspect = {
    Id: "abc",
    Name: "/minecraft",
    Image: "itzg/minecraft-server:java25",
    Config: {
      Image: "itzg/minecraft-server:java25",
      Env: ["VERSION=1.21.4", "EULA=TRUE", "TYPE=PAPER"],
      Labels: { "x.label": "y" },
    },
    HostConfig: {
      Binds: ["./data:/data"],
      RestartPolicy: { Name: "unless-stopped" },
    },
    NetworkSettings: { Networks: { mc_default: { Aliases: ["minecraft"] } } },
  };
  const payload = recreatePayload(raw, ["VERSION=1.21.5", "EULA=TRUE", "TYPE=PAPER"]);
  assert.equal((payload as { Image: string }).Image, "itzg/minecraft-server:java25");
  assert.deepEqual((payload as { Env: string[] }).Env, [
    "VERSION=1.21.5",
    "EULA=TRUE",
    "TYPE=PAPER",
  ]);
  const networkingConfig = (payload as { NetworkingConfig?: { EndpointsConfig: Record<string, unknown> } })
    .NetworkingConfig;
  assert.ok(networkingConfig);
  assert.ok(networkingConfig.EndpointsConfig["mc_default"]);
  assert.deepEqual(
    (payload as { HostConfig: Record<string, unknown> }).HostConfig
      .RestartPolicy,
    { Name: "unless-stopped" },
  );
});

test("ensureUdpPortBinding adds the udp port to a container that lacks it", () => {
  // A beacon created before the compose voice port existed: only the TCP game
  // port is bound.
  const payload: Record<string, unknown> = {
    ExposedPorts: { "25565/tcp": {} },
    HostConfig: {
      PortBindings: { "25565/tcp": [{ HostIp: "", HostPort: "25565" }] },
      RestartPolicy: { Name: "unless-stopped" },
    },
  };
  ensureUdpPortBinding(payload, 24454, 24454);

  assert.deepEqual(payload.ExposedPorts, {
    "25565/tcp": {},
    "24454/udp": {},
  });
  const hostConfig = payload.HostConfig as Record<string, unknown>;
  assert.deepEqual(hostConfig.PortBindings, {
    "25565/tcp": [{ HostIp: "", HostPort: "25565" }],
    "24454/udp": [{ HostIp: "", HostPort: "24454" }],
  });
  // Untouched HostConfig fields survive.
  assert.deepEqual(hostConfig.RestartPolicy, { Name: "unless-stopped" });
});

test("ensureUdpPortBinding preserves an existing voice binding", () => {
  // A fresh container Compose already mapped the port (custom host port).
  const payload: Record<string, unknown> = {
    ExposedPorts: { "24454/udp": {} },
    HostConfig: {
      PortBindings: { "24454/udp": [{ HostIp: "", HostPort: "24460" }] },
    },
  };
  ensureUdpPortBinding(payload, 24454, 24454);
  const hostConfig = payload.HostConfig as Record<string, unknown>;
  // Not overwritten with the default host port.
  assert.deepEqual(hostConfig.PortBindings, {
    "24454/udp": [{ HostIp: "", HostPort: "24460" }],
  });
});

test("ensureUdpPortBinding binds voice and Bedrock side by side", () => {
  const payload: Record<string, unknown> = {};
  ensureUdpPortBinding(payload, 24454, 24454);
  ensureUdpPortBinding(payload, 19132, 19140);
  assert.deepEqual(payload.ExposedPorts, { "24454/udp": {}, "19132/udp": {} });
  assert.deepEqual((payload.HostConfig as Record<string, unknown>).PortBindings, {
    "24454/udp": [{ HostIp: "", HostPort: "24454" }],
    "19132/udp": [{ HostIp: "", HostPort: "19140" }],
  });
});

test("ensureUdpPortBinding handles a payload with no port maps yet", () => {
  const payload: Record<string, unknown> = {};
  ensureUdpPortBinding(payload, 24454, 24454);
  assert.deepEqual(payload.ExposedPorts, { "24454/udp": {} });
  assert.deepEqual((payload.HostConfig as Record<string, unknown>).PortBindings, {
    "24454/udp": [{ HostIp: "", HostPort: "24454" }],
  });
});

test("recreatePayload resizes an existing Minecraft memory cap from MEMORY overrides", () => {
  const raw: ContainerRawInspect = {
    Id: "abc",
    Name: "/minecraft",
    Image: "itzg/minecraft-server:java25",
    Config: {
      Image: "itzg/minecraft-server:java25",
      Env: ["VERSION=1.21.4", "EULA=TRUE", "TYPE=PAPER", "MEMORY=8G"],
    },
    HostConfig: {
      Memory: mib(12 * 1024),
      MemorySwap: mib(12 * 1024),
      MemoryReservation: mib(20 * 1024),
      RestartPolicy: { Name: "unless-stopped" },
    },
    NetworkSettings: { Networks: { mc_default: { Aliases: ["minecraft"] } } },
  };

  const payload = recreatePayload(raw, [
    "VERSION=1.21.4",
    "EULA=TRUE",
    "TYPE=PAPER",
    "MEMORY=8G",
    "MAX_MEMORY=12G",
  ]);

  const hostConfig = (payload as { HostConfig: Record<string, unknown> }).HostConfig;
  assert.equal(hostConfig.Memory, mib(18 * 1024));
  assert.equal(hostConfig.MemorySwap, mib(18 * 1024));
  assert.equal(hostConfig.MemoryReservation, mib(18 * 1024));
  assert.deepEqual(hostConfig.RestartPolicy, { Name: "unless-stopped" });
});

test("recreatePayload applies an opt-in MC_CPU_LIMIT to NanoCpus", () => {
  const prev = process.env.MC_CPU_LIMIT;
  process.env.MC_CPU_LIMIT = "3";
  try {
    const env = ["VERSION=1.21.4", "EULA=TRUE", "TYPE=PAPER", "MEMORY=8G"];
    const raw = makeRawInspect(env, { Memory: mib(12 * 1024) });
    const payload = recreatePayload(raw, env);
    const hostConfig = (payload as { HostConfig: Record<string, unknown> }).HostConfig;
    assert.equal(hostConfig.NanoCpus, 3_000_000_000);
    // Memory is still reconciled alongside the new CPU cap.
    assert.equal(hostConfig.Memory, mib(12 * 1024));
    assert.deepEqual(hostConfig.RestartPolicy, { Name: "unless-stopped" });
  } finally {
    if (prev === undefined) delete process.env.MC_CPU_LIMIT;
    else process.env.MC_CPU_LIMIT = prev;
  }
});

test("recreatePayload leaves NanoCpus unmanaged when MC_CPU_LIMIT is unset or 0", () => {
  const prev = process.env.MC_CPU_LIMIT;
  const env = ["VERSION=1.21.4", "EULA=TRUE", "TYPE=PAPER", "MEMORY=8G"];
  try {
    // 0 / empty: opt-out — never imposes a cap on an uncapped container.
    for (const value of ["0", ""]) {
      process.env.MC_CPU_LIMIT = value;
      const raw = makeRawInspect(env, { Memory: mib(12 * 1024) });
      const payload = recreatePayload(raw, env);
      const hostConfig = (payload as { HostConfig: Record<string, unknown> }).HostConfig;
      assert.equal(hostConfig.NanoCpus, undefined);
    }
    // Entirely unset: a cap already on the container is carried forward as-is.
    delete process.env.MC_CPU_LIMIT;
    const raw = makeRawInspect(env, { Memory: mib(12 * 1024), NanoCpus: 2_000_000_000 });
    const payload = recreatePayload(raw, env);
    const hostConfig = (payload as { HostConfig: Record<string, unknown> }).HostConfig;
    assert.equal(hostConfig.NanoCpus, 2_000_000_000);
  } finally {
    if (prev === undefined) delete process.env.MC_CPU_LIMIT;
    else process.env.MC_CPU_LIMIT = prev;
  }
});

test("executor reports `alreadyRunning` includes the running op so UI can navigate to it", async () => {
  const { db, cleanup } = withDb();
  try {
    let release!: () => void;
    const blocked = new Promise<void>((r) => {
      release = r;
    });
    const slow: OperationHandler = async (ctx: OperationContext) => {
      ctx.phase("running");
      await blocked;
    };
    const exec = new OperationsExecutor(db, {
      docker: makeFakeDocker(),
      server: idleServer,
      handlers: { "lifecycle.restart": slow },
    });
    const first = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    if (first.alreadyRunning) throw new Error("expected fresh enqueue");
    await new Promise((r) => setImmediate(r));

    const second = exec.enqueue("lifecycle.restart", null, {
      requestedByUserId: null,
      requestId: null,
    });
    assert.equal(second.alreadyRunning, true);
    if (!second.alreadyRunning) throw new Error("unreachable");
    assert.equal(second.runningOp.id, first.id);
    assert.equal(second.runningOp.status, "running");

    release();
    await exec.waitForIdle();
  } finally {
    cleanup();
  }
});

// ---- Per-world version-downgrade safety ----

test("assessVersionDowngrade is per-world: record and cache can clear a container-level downgrade", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-assess-downgrade-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    // Both worlds exist on disk (no fresh-world escape hatch).
    for (const world of ["world", "modded_121"]) {
      mkdirSync(join(dataDir, world), { recursive: true });
      writeFileSync(join(dataDir, world, "level.dat"), "x");
    }
    const liveEnv = { VERSION: "26.1.2", LEVEL: "world", TYPE: "PAPER" };

    // Upgrades and same-version are not downgrades at all.
    assert.deepEqual(
      await assessVersionDowngrade({
        db,
        effectivePatch: { VERSION: "26.2.0" },
        liveEnv,
        currentManaged: {},
      }),
      { kind: "none" },
    );

    // Existing world, no record, no cache: blocked (the old rule).
    const blocked = await assessVersionDowngrade({
      db,
      effectivePatch: { VERSION: "1.21.1", LEVEL: "modded_121" },
      liveEnv,
      currentManaged: {},
    });
    assert.equal(blocked.kind, "blocked");

    // A per-world record at <= the requested version clears it.
    recordWorldVersion(db, "modded_121", "1.21.1");
    const allowed = await assessVersionDowngrade({
      db,
      effectivePatch: { VERSION: "1.21.1", LEVEL: "modded_121" },
      liveEnv,
      currentManaged: {},
    });
    assert.equal(allowed.kind, "allowed");

    // ...but never a record at a NEWER version than requested.
    recordWorldVersion(db, "modded_121", "26.1.2");
    const reBlocked = await assessVersionDowngrade({
      db,
      effectivePatch: { VERSION: "1.21.1", LEVEL: "modded_121" },
      liveEnv,
      currentManaged: {},
    });
    assert.equal(reBlocked.kind, "blocked");

    // The LIVE container boots the target world at the newer version: the
    // world has seen that version, so neither record nor cache may clear the
    // downgrade (same-world downgrades stay blocked, as before).
    recordWorldVersion(db, "world", "1.21.1");
    const sameWorld = await assessVersionDowngrade({
      db,
      effectivePatch: { VERSION: "1.21.1", LEVEL: "world" },
      liveEnv,
      currentManaged: { VERSION: "1.21.1", LEVEL: "world" },
    });
    assert.equal(sameWorld.kind, "blocked");

    // Transitional cache fallback (installs predating the record): the
    // managed-env cache names this very world at a compatible version —
    // the compose-revert recovery path (live says 26.1.2, cache 1.21.1).
    const recovered = await assessVersionDowngrade({
      db,
      effectivePatch: { VERSION: "1.21.1", LEVEL: "cache_world" },
      liveEnv,
      currentManaged: { VERSION: "1.21.1", LEVEL: "cache_world" },
    });
    assert.equal(recovered.kind, "allowed");
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler allows a downgrade onto a world recorded at the requested version", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-recorded-world-downgrade-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    // The target world exists on disk (created by an earlier 1.21.1 boot) —
    // the fresh-world rule does NOT apply; only the record clears the guard.
    mkdirSync(join(dataDir, "modded_121"), { recursive: true });
    writeFileSync(join(dataDir, "modded_121", "level.dat"), "x");
    recordWorldVersion(db, "modded_121", "1.21.1");

    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=26.1.2",
          "LEVEL=world",
          "EULA=TRUE",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { VERSION: "1.21.1", LEVEL: "modded_121" } },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    assert.deepEqual(
      calls.filter((c) => c === "stop" || c === "create" || c === "start"),
      ["stop", "create", "start"],
    );
    assert.equal(getManagedEnv(db).VERSION, "1.21.1");
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler records the booted world's version after a healthy boot", async () => {
  const { db, cleanup } = withDb();
  try {
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=1.21.4",
          "LEVEL=worldx",
          "EULA=TRUE",
          "TYPE=PAPER",
        ]);
      },
      async create() {
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { VERSION: "1.21.5" } },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    assert.equal(getWorldVersion(db, "worldx"), "1.21.5");
  } finally {
    cleanup();
  }
});

test("assessVersionDowngrade consults the world record when no current version is known", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-assess-downgrade-nocur-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    mkdirSync(join(dataDir, "world"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");

    // Materialization shape: no live container env (VERSION stripped from
    // the captured base) and an empty cache. The per-world record is still
    // authoritative — an older server must not boot a world known newer.
    recordWorldVersion(db, "world", "26.1.2");
    const blocked = await assessVersionDowngrade({
      db,
      effectivePatch: { VERSION: "1.21.1", LEVEL: "world" },
      liveEnv: {},
      currentManaged: {},
    });
    assert.equal(blocked.kind, "blocked");

    // A compatible record stays quiet.
    recordWorldVersion(db, "world", "1.21.1");
    assert.deepEqual(
      await assessVersionDowngrade({
        db,
        effectivePatch: { VERSION: "1.21.1", LEVEL: "world" },
        liveEnv: {},
        currentManaged: {},
      }),
      { kind: "none" },
    );
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("assessVersionDowngrade hard-blocks (un-bypassable) when the world on disk is physically newer than requested", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-ondisk-newer-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    // The reported failure: the env strings say 26.1.2 (so the legacy guard
    // wouldn't even see a downgrade — same version) but the world's level.dat is
    // really 26.2. Reading the bytes catches it; the stale record can't clear it.
    writeWorldLevelDat(dataDir, "friends", {
      versionName: "26.2",
      dataVersion: 4189,
    });
    recordWorldVersion(db, "friends", "26.1.2");
    const res = await assessVersionDowngrade({
      db,
      effectivePatch: { VERSION: "26.1.2", LEVEL: "friends" },
      liveEnv: { VERSION: "26.1.2", LEVEL: "friends" },
      currentManaged: { VERSION: "26.1.2", LEVEL: "friends" },
    });
    assert.equal(res.kind, "blocked");
    // Un-bypassable: no jar swap can load a 26.2 world on a 26.1.2 server.
    assert.equal(res.kind === "blocked" ? res.bypassable : undefined, false);
    assert.match(res.kind === "blocked" ? res.warning : "", /26\.2/);
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("assessVersionDowngrade allows when the world on disk is older than requested (clears a stale-env false positive)", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-ondisk-older-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    // Live + cache say 26.2 (the legacy guard would block 26.2 → 1.21.1), but
    // the bytes on disk are really 1.21.1, so booting 1.21.1 is version-safe.
    writeWorldLevelDat(dataDir, "world", {
      versionName: "1.21.1",
      dataVersion: 3953,
    });
    const res = await assessVersionDowngrade({
      db,
      effectivePatch: { VERSION: "1.21.1", LEVEL: "world" },
      liveEnv: { VERSION: "26.2", LEVEL: "world" },
      currentManaged: { VERSION: "26.2", LEVEL: "world" },
    });
    assert.equal(res.kind, "allowed");
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler refuses an un-bypassable downgrade even WITH the override when the world on disk is newer", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-recreate-ondisk-newer-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    writeWorldLevelDat(dataDir, "world", {
      versionName: "26.2",
      dataVersion: 4189,
    });
    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=26.2",
          "LEVEL=world",
          "EULA=TRUE",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      // The operator tries to force it; a level.dat-proven block ignores the flag.
      { envOverrides: { VERSION: "26.1.2" }, allowUnsafeVersionDowngrade: true },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "failed");
    assert.equal(
      calls.includes("create"),
      false,
      "must not recreate a container that physically cannot boot",
    );
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("lifecycleRecreateHandler boots a version change when the world on disk is older than requested", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-recreate-ondisk-older-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    // Live env claims 26.1.2; the world on disk is really 1.21.1, so requesting
    // 1.21.1 is an upgrade-or-equal for the world — allowed through to boot.
    writeWorldLevelDat(dataDir, "world", {
      versionName: "1.21.1",
      dataVersion: 3953,
    });
    const calls: string[] = [];
    const docker = makeFakeDocker({
      async inspectRaw() {
        return makeRawInspect([
          "VERSION=26.1.2",
          "LEVEL=world",
          "EULA=TRUE",
          "TYPE=PAPER",
        ]);
      },
      async stop() {
        calls.push("stop");
      },
      async create() {
        calls.push("create");
        return "new-id";
      },
      async start() {
        calls.push("start");
      },
    });
    const exec = new OperationsExecutor(db, {
      docker,
      server: idleServer,
      handlers: { "lifecycle.recreate": lifecycleRecreateHandler },
    });
    const r = exec.enqueue(
      "lifecycle.recreate",
      { envOverrides: { VERSION: "1.21.1", LEVEL: "world" } },
      { requestedByUserId: null, requestId: null },
    );
    if (r.alreadyRunning) throw new Error("expected fresh enqueue");
    await exec.waitForIdle();

    const op = getOperation(db, r.id);
    assert.equal(op?.status, "succeeded");
    assert.deepEqual(
      calls.filter((c) => c === "stop" || c === "create" || c === "start"),
      ["stop", "create", "start"],
    );
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

test("assessVersionDowngrade checks the on-disk world against the RETAINED version when the patch omits VERSION", async () => {
  const { db, cleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "mc-ondisk-novers-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    // The patch changes only MEMORY — no VERSION — so the recreate keeps the
    // retained 26.1.2 pin. The world on disk is really 26.2, so booting the
    // retained jar can't load it. Keying off effectivePatch.VERSION alone would
    // skip the guard entirely (the pre-fix bug); the effective-version resolve
    // makes it fire.
    writeWorldLevelDat(dataDir, "world", {
      versionName: "26.2",
      dataVersion: 4189,
    });
    const res = await assessVersionDowngrade({
      db,
      effectivePatch: { MEMORY: "8G", LEVEL: "world" },
      liveEnv: { VERSION: "26.1.2", LEVEL: "world" },
      currentManaged: { VERSION: "26.1.2", LEVEL: "world" },
    });
    assert.equal(res.kind, "blocked");
    assert.equal(res.kind === "blocked" ? res.bypassable : undefined, false);
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    cleanup();
  }
});

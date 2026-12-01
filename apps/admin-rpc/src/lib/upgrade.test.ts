import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  UPGRADE_STATUS_SCHEMA_VERSION,
  type UpgradeStatus,
} from "@beacon/shared/upgrade-status";
import {
  UPGRADE_HELPER_CONTAINER,
  UPGRADE_HELPER_LABEL,
  UPGRADE_HELPER_PROJECT_LABEL,
  UPGRADE_HELPER_TARGET_LABEL,
} from "@beacon/shared/upgrade-helper";
import type { ContainerRawInspect, DockerClient } from "./docker.js";
import {
  cancelUpgrade,
  cliImageFor,
  hostUpgradeHold,
  readUpgradeStatus,
  spawnUpgrade,
  upgradeStatusView,
  writeUpgradeStatus,
} from "./upgrade.js";

const SELF_RAW = {
  Mounts: [
    { Destination: "/data", Type: "volume", Name: "survival_web-data" },
    { Destination: "/mc-data", Type: "bind", Name: "" },
  ],
  Config: { Labels: { "com.docker.compose.project": "survival" } },
} as unknown as ContainerRawInspect;

function notFound(name: string): Error {
  return new Error(`GET /containers/${name}/json → 404 (container missing?)`);
}

// Minimal fake that records what spawnUpgrade asks the daemon to do. By
// default only the admin-rpc container itself exists; helpers resolve 404.
function fakeDocker(opts: {
  /** Raw-inspect results per container name (helper lock states). */
  containers?: Record<string, ContainerRawInspect>;
  logs?: Record<string, string>;
  pullError?: Error;
  createError?: Error;
} = {}): {
  docker: DockerClient;
  calls: {
    pulled: string[];
    created: Array<{ name: string; payload: Record<string, unknown> }>;
    started: string[];
    removed: string[];
    statusAtPull: UpgradeStatus | null;
  };
  setStatusProbe: (path: string) => void;
} {
  const calls = {
    pulled: [] as string[],
    created: [] as Array<{ name: string; payload: Record<string, unknown> }>,
    started: [] as string[],
    removed: [] as string[],
    statusAtPull: null as UpgradeStatus | null,
  };
  let statusProbePath: string | null = null;
  const docker = {
    inspectRaw: async (name: string) => {
      if (name === process.env.HOSTNAME) return SELF_RAW;
      const found = opts.containers?.[name];
      if (!found) throw notFound(name);
      return found;
    },
    tailLogs: async (name: string) => opts.logs?.[name] ?? "",
    listContainers: async () => [],
    pull: async (image: string) => {
      // Record what the status file said at pull time: the TOCTOU fix
      // requires it to already be active here.
      if (statusProbePath) calls.statusAtPull = readUpgradeStatus(statusProbePath);
      if (opts.pullError) throw opts.pullError;
      calls.pulled.push(image);
    },
    remove: async (name: string) => {
      calls.removed.push(name);
    },
    create: async (name: string, payload: Record<string, unknown>) => {
      if (opts.createError) throw opts.createError;
      calls.created.push({ name, payload });
      return "container-id";
    },
    start: async (name: string) => {
      calls.started.push(name);
    },
  } as unknown as DockerClient;
  return {
    docker,
    calls,
    setStatusProbe: (path: string) => {
      statusProbePath = path;
    },
  };
}

function runningHelper(project: string, target: string): ContainerRawInspect {
  return {
    State: { Running: true },
    Config: {
      Labels: {
        [UPGRADE_HELPER_LABEL]: "true",
        [UPGRADE_HELPER_PROJECT_LABEL]: project,
        [UPGRADE_HELPER_TARGET_LABEL]: target,
      },
    },
  } as unknown as ContainerRawInspect;
}

function exitedHelper(project: string, target: string): ContainerRawInspect {
  const helper = runningHelper(project, target);
  return { ...helper, State: { Running: false, ExitCode: 1 } };
}

function withTmp(): { path: string; dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "beacon-upgrade-test-"));
  return {
    dir,
    path: join(dir, "upgrade-status.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

type SpawnEnv = { cleanup: () => void };

function spawnEnv(overrides: Record<string, string | undefined> = {}): SpawnEnv {
  const keys = [
    "BEACON_PROJECT_DIR",
    "HOSTNAME",
    "GH_TOKEN",
    "BEACON_CLI_INSTALL_DIR",
    "BEACON_UPGRADE_MIN_FREE_MEM_MIB",
    "BEACON_UPGRADE_MIN_FREE_DISK_MIB",
    "BEACON_IMAGE_REGISTRY",
    "BEACON_REGISTRY_USERNAME",
    "BEACON_REGISTRY_PASSWORD",
    "BEACON_CLI_IMAGE_REPO",
    "BEACON_IMAGE_REPO_PREFIX",
  ];
  const prev = new Map(keys.map((k) => [k, process.env[k]] as const));
  const next: Record<string, string | undefined> = {
    BEACON_PROJECT_DIR: "/home/op/.beacon",
    HOSTNAME: "mc-admin-rpc",
    GH_TOKEN: undefined,
    BEACON_CLI_INSTALL_DIR: undefined,
    ...overrides,
  };
  for (const key of keys) {
    const value = next[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return {
    cleanup: () => {
      for (const [key, value] of prev) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

test("spawnUpgrade builds a safe helper payload under the host-global name", async () => {
  const { path, cleanup } = withTmp();
  const env = spawnEnv();
  try {
    const { docker, calls, setStatusProbe } = fakeDocker();
    setStatusProbe(path);
    const res = await spawnUpgrade({
      docker,
      target: "0.21.0",
      previous: "0.20.0",
      requestedByUserId: "user-1",
      now: 1000,
      statusPath: path,
    });

    assert.equal(res.ok, true);
    assert.deepEqual(calls.pulled, [cliImageFor("0.21.0")]);
    assert.equal(calls.started.length, 1);
    assert.equal(calls.created.length, 1);

    const created = calls.created[0];
    assert.ok(created, "a helper container was created");
    // Fixed host-global name: `docker create` on it IS the host-wide mutex.
    assert.equal(created.name, UPGRADE_HELPER_CONTAINER);
    const payload = created.payload;
    // Cmd targets the bind-mounted project dir via --dir.
    assert.deepEqual(payload.Cmd, [
      "upgrade",
      "0.21.0",
      "--yes",
      "--dir",
      "/home/op/.beacon",
    ]);
    assert.equal(payload.WorkingDir, "/home/op/.beacon");

    // Lock-holder labels only — NEVER compose labels (a `compose up
    // --remove-orphans` would delete the helper mid-upgrade).
    assert.deepEqual(payload.Labels, {
      [UPGRADE_HELPER_LABEL]: "true",
      [UPGRADE_HELPER_PROJECT_LABEL]: "survival",
      [UPGRADE_HELPER_TARGET_LABEL]: "0.21.0",
    });

    const host = payload.HostConfig as {
      AutoRemove?: boolean;
      Binds: string[];
      Memory?: number;
      MemorySwap?: number;
    };
    // No AutoRemove: a failed helper must leave its logs readable.
    assert.equal(host.AutoRemove, undefined);
    // Memory-capped so the orchestrator can't pile onto a busy host.
    assert.ok((host.Memory ?? 0) > 0);
    assert.equal(host.MemorySwap, host.Memory);
    // Same-path bind => compose computes the same project name => recreate.
    assert.ok(host.Binds.includes("/home/op/.beacon:/home/op/.beacon:rw"));
    // The resolved (project-prefixed) web-data volume, not the bare name.
    assert.ok(host.Binds.includes("survival_web-data:/data"));
    assert.ok(
      host.Binds.includes("/var/run/docker.sock:/var/run/docker.sock"),
    );

    // TOCTOU fix: the status file was ALREADY active when the (potentially
    // minutes-long) helper-image pull began.
    assert.equal(calls.statusAtPull?.phase, "starting");

    const status = readUpgradeStatus(path);
    assert.equal(status?.phase, "starting");
    assert.equal(status?.target, "0.21.0");
    assert.equal(status?.previous, "0.20.0");
    assert.equal(status?.schema, UPGRADE_STATUS_SCHEMA_VERSION);
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("spawnUpgrade mounts the host CLI install dir when recorded", async () => {
  const { path, cleanup } = withTmp();
  const env = spawnEnv({ BEACON_CLI_INSTALL_DIR: "/home/op/.local/share/beacon-cli" });
  try {
    const { docker, calls } = fakeDocker();
    const res = await spawnUpgrade({
      docker,
      target: "0.21.0",
      previous: "0.20.0",
      requestedByUserId: null,
      now: 1000,
      statusPath: path,
    });

    assert.equal(res.ok, true);
    const payload = calls.created[0]?.payload;
    assert.ok(payload, "a helper container was created");
    assert.ok(
      (payload.Env as string[]).includes("BEACON_HOST_CLI_DIR=/host-beacon-cli"),
    );
    assert.ok(
      (payload.HostConfig as { Binds: string[] }).Binds.includes(
        "/home/op/.local/share/beacon-cli:/host-beacon-cli:rw",
      ),
    );
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("spawnUpgrade forwards the registry override + credentials to the helper", async () => {
  // So a beacon configured to use the mirror (BEACON_IMAGE_REGISTRY in its
  // .env → admin-rpc env) upgrades through the SAME registry, with login creds,
  // instead of falling back to ghcr.io. Unset knobs are not forwarded.
  const { path, cleanup } = withTmp();
  const env = spawnEnv({
    BEACON_IMAGE_REGISTRY: "registry.beacon-mc.io",
    BEACON_REGISTRY_USERNAME: "ci-publisher",
    BEACON_REGISTRY_PASSWORD: "s3cret",
  });
  try {
    const { docker, calls } = fakeDocker();
    const res = await spawnUpgrade({
      docker,
      target: "0.21.0",
      previous: "0.20.0",
      requestedByUserId: null,
      now: 1000,
      statusPath: path,
    });
    assert.equal(res.ok, true);
    const helperEnv = calls.created[0]?.payload.Env as string[];
    assert.ok(helperEnv.includes("BEACON_IMAGE_REGISTRY=registry.beacon-mc.io"));
    assert.ok(helperEnv.includes("BEACON_REGISTRY_USERNAME=ci-publisher"));
    assert.ok(helperEnv.includes("BEACON_REGISTRY_PASSWORD=s3cret"));
    assert.ok(
      !helperEnv.some((e) => e.startsWith("BEACON_CLI_IMAGE_REPO=")),
      "unset overrides are not forwarded as empty entries",
    );
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("spawnUpgrade refuses when the project dir is unknown", async () => {
  const { path, cleanup } = withTmp();
  const env = spawnEnv({ BEACON_PROJECT_DIR: undefined });
  try {
    const { docker, calls } = fakeDocker();
    const res = await spawnUpgrade({
      docker,
      target: "0.21.0",
      previous: "0.20.0",
      requestedByUserId: null,
      now: 1,
      statusPath: path,
    });
    assert.equal(res.ok, false);
    assert.equal(calls.created.length, 0, "must not create a helper");
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("spawnUpgrade refuses while any helper is running on the host", async () => {
  const { path, cleanup } = withTmp();
  const env = spawnEnv();
  try {
    const { docker, calls } = fakeDocker({
      containers: {
        [UPGRADE_HELPER_CONTAINER]: runningHelper("creative", "0.22.0"),
      },
    });
    const res = await spawnUpgrade({
      docker,
      target: "0.21.0",
      previous: "0.20.0",
      requestedByUserId: null,
      now: 1,
      statusPath: path,
    });
    assert.equal(res.ok, false);
    assert.match(res.ok ? "" : res.reason, /creative/);
    assert.match(res.ok ? "" : res.reason, /0\.22\.0/);
    assert.equal(calls.created.length, 0);
    // Crucially, this beacon's own status file is untouched — a busy host
    // must not lock THIS beacon's lifecycle ops.
    assert.equal(existsSync(path), false);
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("spawnUpgrade reaps a finished helper and persists its log first", async () => {
  const { path, dir, cleanup } = withTmp();
  const env = spawnEnv();
  try {
    const { docker, calls } = fakeDocker({
      containers: {
        [UPGRADE_HELPER_CONTAINER]: exitedHelper("survival", "0.20.0"),
      },
      logs: { [UPGRADE_HELPER_CONTAINER]: "deploy failed: web unhealthy\n" },
    });
    const res = await spawnUpgrade({
      docker,
      target: "0.21.0",
      previous: "0.20.0",
      requestedByUserId: null,
      now: 1,
      statusPath: path,
    });
    assert.equal(res.ok, true);
    assert.ok(calls.removed.includes(UPGRADE_HELPER_CONTAINER));

    const logDir = join(dir, "upgrade-logs");
    const logs = readdirSync(logDir);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /-to-0\.20\.0\.log$/);
    assert.match(readFileSync(join(logDir, logs[0]!), "utf8"), /web unhealthy/);
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("spawnUpgrade finalizes the status file when the helper pull fails", async () => {
  const { path, cleanup } = withTmp();
  const env = spawnEnv();
  try {
    const { docker } = fakeDocker({ pullError: new Error("network unreachable") });
    const res = await spawnUpgrade({
      docker,
      target: "0.21.0",
      previous: "0.20.0",
      requestedByUserId: null,
      now: 1,
      statusPath: path,
    });
    assert.equal(res.ok, false);
    const status = readUpgradeStatus(path);
    assert.equal(status?.phase, "failed");
    assert.equal(status?.done, true);
    assert.match(status?.error ?? "", /network unreachable/);
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("spawnUpgrade treats a create name-conflict as host-busy and recovers its lock", async () => {
  const { path, cleanup } = withTmp();
  const env = spawnEnv();
  try {
    const { docker } = fakeDocker({
      createError: new Error(
        'POST /containers/create → 409: {"message":"Conflict. The container name is already in use"}',
      ),
    });
    const res = await spawnUpgrade({
      docker,
      target: "0.21.0",
      previous: "0.20.0",
      requestedByUserId: null,
      now: 1,
      statusPath: path,
    });
    assert.equal(res.ok, false);
    // The status file must be terminal so THIS beacon's lock releases.
    const status = readUpgradeStatus(path);
    assert.equal(status?.phase, "failed");
    assert.equal(status?.done, true);
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("cancelUpgrade refuses to cancel another beacon's upgrade", async () => {
  const { path, cleanup } = withTmp();
  const env = spawnEnv();
  try {
    const { docker, calls } = fakeDocker({
      containers: {
        [UPGRADE_HELPER_CONTAINER]: runningHelper("creative", "0.22.0"),
      },
    });
    const res = await cancelUpgrade({
      docker,
      project: "survival",
      now: 1,
      statusPath: path,
    });
    assert.equal(res.cancelled, false);
    assert.match(res.reason ?? "", /creative/);
    assert.equal(calls.removed.length, 0);
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("cancelUpgrade removes our own helper and finalizes the status file", async () => {
  const { path, cleanup } = withTmp();
  const env = spawnEnv();
  try {
    writeUpgradeStatus(
      {
        schema: UPGRADE_STATUS_SCHEMA_VERSION,
        target: "0.21.0",
        previous: "0.20.0",
        phase: "pulling",
        done: false,
        ok: null,
        message: null,
        error: null,
        startedAt: 0,
        updatedAt: 0,
        requestedByUserId: null,
      },
      path,
    );
    const { docker, calls } = fakeDocker({
      containers: {
        [UPGRADE_HELPER_CONTAINER]: runningHelper("survival", "0.21.0"),
      },
      logs: { [UPGRADE_HELPER_CONTAINER]: "pulling images…\n" },
    });
    const res = await cancelUpgrade({
      docker,
      project: "survival",
      now: 99,
      statusPath: path,
    });
    assert.equal(res.cancelled, true);
    assert.ok(calls.removed.includes(UPGRADE_HELPER_CONTAINER));
    const status = readUpgradeStatus(path);
    assert.equal(status?.phase, "failed");
    assert.equal(status?.done, true);
    assert.match(status?.error ?? "", /[Cc]ancelled/);
  } finally {
    env.cleanup();
    cleanup();
  }
});

test("hostUpgradeHold exposes the lock holder", async () => {
  const env = spawnEnv();
  try {
    const { docker } = fakeDocker({
      containers: {
        [UPGRADE_HELPER_CONTAINER]: runningHelper("survival", "0.21.0"),
      },
    });
    assert.deepEqual(await hostUpgradeHold(docker), {
      project: "survival",
      target: "0.21.0",
      running: true,
    });

    const { docker: empty } = fakeDocker();
    assert.equal(await hostUpgradeHold(empty), null);
  } finally {
    env.cleanup();
  }
});

test("upgradeStatusView reflects heartbeat staleness", () => {
  const { path, cleanup } = withTmp();
  try {
    const base: UpgradeStatus = {
      schema: UPGRADE_STATUS_SCHEMA_VERSION,
      target: "0.21.0",
      previous: "0.20.0",
      phase: "waiting",
      done: false,
      ok: null,
      message: null,
      error: null,
      startedAt: 0,
      updatedAt: 1_000_000,
      requestedByUserId: null,
    };
    writeUpgradeStatus(base, path);

    // Fresh heartbeat => active.
    assert.equal(upgradeStatusView(1_000_000 + 10_000, path).active, true);
    // Stale (> 5min) => not active, so the lock releases.
    assert.equal(
      upgradeStatusView(1_000_000 + 6 * 60 * 1000, path).active,
      false,
    );

    // Terminal phase => never active even if just written.
    writeFileSync(
      path,
      JSON.stringify({ ...base, phase: "succeeded", done: true, ok: true }),
    );
    assert.equal(upgradeStatusView(1_000_000 + 1000, path).active, false);
  } finally {
    cleanup();
  }
});

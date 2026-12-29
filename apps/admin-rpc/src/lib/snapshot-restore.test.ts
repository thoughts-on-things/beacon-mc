import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { makeSnapshotRestoreHandler } from "./snapshot-restore.js";
import type {
  ResticMaterialize,
  SnapshotExtractor,
  SnapshotRestoreArgs,
} from "./snapshot-restore.js";
import type { OperationContext, OperationHandler } from "./operations-executor.js";
import type { SnapshotManifest } from "@beacon/shared/snapshot-manifest";
import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import {
  getLoadout,
  saveLoadout,
  setActiveLoadoutId,
} from "@beacon/shared/loadouts-service";
import { writeWorldLevelDat } from "./level-dat-fixture.js";
import {
  getLiveContainerEnv,
  invalidateLiveContainerEnvCache,
} from "./live-container-env.js";

// ---- scaffolding ----

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "snap-restore-db-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw
      // EPERM. retryDelay/maxRetries ride out any residual transient lock.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

type Harness = {
  ctx: OperationContext;
  phases: string[];
  logs: { level: string; message: string }[];
};

function harness(db: DB, args: Partial<SnapshotRestoreArgs>): Harness {
  const phases: string[] = [];
  const logs: { level: string; message: string }[] = [];
  const ctx = {
    operationId: "op-restore",
    args,
    phase: (label: string) => phases.push(label),
    log: (level: string, message: string) => logs.push({ level, message }),
    host: { shareFiles: async () => {} } as never,
    rcon: {} as never,
    db,
    sleep: async () => {},
  } as unknown as OperationContext;
  return { ctx, phases, logs };
}

// A snapshot dir (manifest sidecar + optional archive) and a data dir
// seeded with a `world/` + `config/` the restore swaps over.
function scene(opts: {
  manifest: Partial<SnapshotManifest> & { id: string };
  withArchive?: boolean;
}): { dataDir: string; backupsDir: string; cleanup: () => void } {
  const dataDir = mkdtempSync(join(tmpdir(), "snap-restore-data-"));
  const backupsDir = mkdtempSync(join(tmpdir(), "snap-restore-out-"));
  mkdirSync(join(dataDir, "world"));
  writeFileSync(join(dataDir, "world", "ORIGINAL"), "live");
  mkdirSync(join(dataDir, "config"));

  const m = opts.manifest;
  const manifest: SnapshotManifest = {
    schemaVersion: 1,
    id: m.id,
    name: m.name ?? null,
    note: null,
    kind: m.kind ?? "full",
    trigger: m.trigger ?? "manual",
    pinned: false,
    createdAt: m.createdAt ?? 1000,
    createdByUserId: null,
    operationId: null,
    beaconVersion: null,
    server: m.server ?? fullServer,
    world: m.world ?? null,
    integrity: null,
    uploads: [],
  };
  writeFileSync(
    join(backupsDir, `${m.id}.snapshot.json`),
    JSON.stringify(manifest),
  );
  if (opts.withArchive && manifest.world) {
    writeFileSync(join(backupsDir, manifest.world.archiveName), "archive-bytes");
  }
  return {
    dataDir,
    backupsDir,
    cleanup: () => {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      rmSync(backupsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

const fullServer: SnapshotManifest["server"] = {
  loaderId: "fabric",
  loaderLabel: "Fabric",
  mcVersion: "1.21.4",
  managedEnv: { TYPE: "FABRIC", VERSION: "1.21.4", MODRINTH_PROJECTS: "create" },
  mods: [{ provider: "modrinth", slug: "create", versionId: null }],
};

function fullWorld(
  id: string,
  paths = ["world"],
  version: { dataVersion?: number | null; versionName?: string | null } = {},
): SnapshotManifest["world"] {
  return {
    engine: "tar",
    levelName: "world",
    archiveName: `${id}.data.tar.gz`,
    archivePaths: paths,
    excludes: [],
    sizeBytes: 13,
    resticSnapshotId: null,
    repoId: null,
    deltaBytes: null,
    dataVersion: version.dataVersion ?? null,
    versionName: version.versionName ?? null,
  };
}

// An extractor that simulates a real `tar -xzf` by writing fresh
// `world/` (and `config/`) directories with a RESTORED marker.
const fakeExtractor: SnapshotExtractor = async ({ destDir }) => {
  mkdirSync(join(destDir, "world"), { recursive: true });
  writeFileSync(join(destDir, "world", "RESTORED"), "snap");
  mkdirSync(join(destDir, "config"), { recursive: true });
};

type Calls = { stop: number; recreate: number; start: number; safety: number };

function stubHandlers(): {
  calls: Calls;
  stopHandler: OperationHandler;
  recreateHandler: OperationHandler;
  startHandler: OperationHandler;
  backupCreateHandler: OperationHandler;
} {
  const calls: Calls = { stop: 0, recreate: 0, start: 0, safety: 0 };
  return {
    calls,
    stopHandler: async () => {
      calls.stop += 1;
      return {};
    },
    recreateHandler: async () => {
      calls.recreate += 1;
      return {};
    },
    startHandler: async () => {
      calls.start += 1;
      return {};
    },
    backupCreateHandler: async () => {
      calls.safety += 1;
      return {};
    },
  };
}

// ---- validation ----

test("restore rejects an empty scope", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({ manifest: { id: "snap_a" } });
  try {
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      ...stubHandlers(),
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_a",
      restoreWorld: false,
      restoreConfig: false,
    });
    await assert.rejects(h(ctx), /scope is empty/);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("restore rejects an unknown snapshot", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({ manifest: { id: "snap_a" } });
  try {
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      ...stubHandlers(),
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_missing",
      restoreWorld: true,
      restoreConfig: true,
    });
    await assert.rejects(h(ctx), /no longer exists/);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("restore rejects World scope on a config-only snapshot", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({ manifest: { id: "snap_cfg", kind: "config", server: fullServer } });
  try {
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      ...stubHandlers(),
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_cfg",
      restoreWorld: true,
      restoreConfig: true,
    });
    await assert.rejects(h(ctx), /config-only/);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

// ---- happy paths ----

test("full restore swaps the world, applies config, and cleans up", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: {
      id: "snap_full",
      server: fullServer,
      world: fullWorld("snap_full", ["world", "config"]),
    },
    withArchive: true,
  });
  try {
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      extractor: fakeExtractor,
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_full",
      restoreWorld: true,
      restoreConfig: true,
      safetySnapshot: true,
    });
    await h(ctx);

    assert.equal(stubs.calls.safety, 1, "a safety snapshot was taken");
    assert.equal(stubs.calls.stop, 1, "the server was stopped for the swap");
    assert.equal(stubs.calls.recreate, 1, "config was applied via recreate");
    // The restored world is in place; the original is gone.
    assert.ok(existsSync(join(s.dataDir, "world", "RESTORED")));
    assert.ok(!existsSync(join(s.dataDir, "world", "ORIGINAL")));
    // The aside `.bak-` directories were removed on success.
    const leftovers = mkdtempLeftovers(s.dataDir);
    assert.deepEqual(leftovers, [], "no .bak- directories left behind");
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("restore fast-fails (before any swap) when the snapshot's world is newer than its configured version", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  // The snapshot's config requests 1.21.4 (fullServer) but its world physically
  // carries 1.21.6 — the divergence that crash-looped on restore. The manifest
  // now records the real world version, so we refuse it up front.
  const s = scene({
    manifest: {
      id: "snap_mismatch",
      server: fullServer,
      world: fullWorld("snap_mismatch", ["world", "config"], {
        versionName: "1.21.6",
      }),
    },
    withArchive: true,
  });
  try {
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      extractor: fakeExtractor,
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_mismatch",
      restoreWorld: true,
      restoreConfig: true,
      safetySnapshot: true,
    });
    await assert.rejects(h(ctx), /can't be restored as-is/);
    // Fast-fail: no safety snapshot, no stop, no recreate, no swap.
    assert.equal(stubs.calls.safety, 0);
    assert.equal(stubs.calls.stop, 0);
    assert.equal(stubs.calls.recreate, 0);
    // The live world is untouched.
    assert.ok(existsSync(join(s.dataDir, "world", "ORIGINAL")));
    assert.deepEqual(mkdtempLeftovers(s.dataDir), []);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("world-only restore refuses (and rolls back) a world newer than the running server", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: {
      id: "snap_wo",
      server: fullServer,
      world: fullWorld("snap_wo", ["world"]),
    },
    withArchive: true,
  });
  try {
    // Live active world is 1.21.1 (the floor the running jar can load); the
    // restored world the extractor swaps in is 26.2 — too new. fullWorld carries
    // no versionName, so this exercises the post-swap on-disk backstop (the
    // pre-v3 path), not the manifest pre-flight.
    writeWorldLevelDat(s.dataDir, "world", {
      versionName: "1.21.1",
      dataVersion: 3953,
    });
    const newerExtractor: SnapshotExtractor = async ({ destDir }) => {
      writeWorldLevelDat(destDir, "world", {
        versionName: "26.2",
        dataVersion: 4189,
      });
      writeFileSync(join(destDir, "world", "RESTORED"), "snap");
    };
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      extractor: newerExtractor,
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_wo",
      restoreWorld: true,
      restoreConfig: false,
      safetySnapshot: false,
    });
    await assert.rejects(h(ctx), /can't load on the current version/);
    // Rolled back: start never ran and the original 1.21.1 world is restored.
    assert.equal(stubs.calls.start, 0);
    assert.ok(existsSync(join(s.dataDir, "world", "ORIGINAL")));
    assert.ok(!existsSync(join(s.dataDir, "world", "RESTORED")));
    assert.deepEqual(mkdtempLeftovers(s.dataDir), []);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("world-only restore resolves the active level from the live container env (compose/.env LEVEL)", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const dataDir = mkdtempSync(join(tmpdir(), "snap-restore-data-"));
  const backupsDir = mkdtempSync(join(tmpdir(), "snap-restore-out-"));
  try {
    // Managed env has NO LEVEL; the live container runs LEVEL=custom_world (set
    // via compose/.env). Prime the live-env cache so the handler reads it.
    invalidateLiveContainerEnvCache();
    await getLiveContainerEnv(async () => ({
      LEVEL: "custom_world",
      VERSION: "1.21.1",
    }));
    // Live custom world is 1.21.1 (floor); the restored one is 26.2 (too new).
    writeWorldLevelDat(dataDir, "custom_world", {
      versionName: "1.21.1",
      dataVersion: 3953,
    });
    writeFileSync(join(dataDir, "custom_world", "ORIGINAL"), "live");

    const manifest: SnapshotManifest = {
      schemaVersion: 3,
      id: "snap_cw",
      name: null,
      note: null,
      kind: "full",
      trigger: "manual",
      pinned: false,
      createdAt: 1,
      createdByUserId: null,
      operationId: null,
      beaconVersion: null,
      server: fullServer,
      world: {
        engine: "tar",
        levelName: "custom_world",
        archiveName: "snap_cw.data.tar.gz",
        archivePaths: ["custom_world"],
        excludes: [],
        sizeBytes: 1,
        resticSnapshotId: null,
        repoId: null,
        deltaBytes: null,
        dataVersion: null,
        versionName: null,
      },
      integrity: null,
      uploads: [],
    };
    writeFileSync(
      join(backupsDir, "snap_cw.snapshot.json"),
      JSON.stringify(manifest),
    );
    writeFileSync(join(backupsDir, "snap_cw.data.tar.gz"), "archive");

    const newerExtractor: SnapshotExtractor = async ({ destDir }) => {
      writeWorldLevelDat(destDir, "custom_world", {
        versionName: "26.2",
        dataVersion: 4189,
      });
    };
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir,
      backupsDir,
      extractor: newerExtractor,
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_cw",
      restoreWorld: true,
      restoreConfig: false,
      safetySnapshot: false,
    });
    // The floor (custom_world @ 1.21.1) only resolves if activeLevel came from
    // the LIVE env — a managed-only read would default to "world" and the check
    // would silently pass.
    await assert.rejects(h(ctx), /Restored world 'custom_world' is Minecraft 26\.2/);
    assert.equal(stubs.calls.start, 0);
    assert.ok(existsSync(join(dataDir, "custom_world", "ORIGINAL")));
  } finally {
    invalidateLiveContainerEnvCache();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    rmSync(backupsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    dbCleanup();
  }
});

test("world+config restore bypasses the legacy string downgrade heuristic (the on-disk guard still gates)", async () => {
  // Restoring an older snapshot swaps its own world in, so the live-vs-snapshot
  // VERSION comparison is the wrong question — and would falsely block worlds
  // whose level.dat version can't be ordered. The restore must pass the bypass
  // to recreate; the recreate's un-bypassable on-disk guard is the real gate.
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: {
      id: "snap_old",
      server: fullServer,
      world: fullWorld("snap_old", ["world", "config"]),
    },
    withArchive: true,
  });
  try {
    let recreateArgs: Record<string, unknown> | null = null;
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      extractor: fakeExtractor,
      clearMapOutput: async () => {},
      ...stubs,
      recreateHandler: async (ctx) => {
        recreateArgs = (ctx.args ?? {}) as Record<string, unknown>;
        return {};
      },
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_old",
      restoreWorld: true,
      restoreConfig: true,
      safetySnapshot: false,
    });
    await h(ctx);
    assert.equal(recreateArgs!.allowUnsafeVersionDowngrade, true);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("config-only restore does NOT bypass the downgrade guard (it boots the live world)", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({ manifest: { id: "snap_cfg2", kind: "config", server: fullServer } });
  try {
    let recreateArgs: Record<string, unknown> | null = null;
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      ...stubs,
      recreateHandler: async (ctx) => {
        recreateArgs = (ctx.args ?? {}) as Record<string, unknown>;
        return {};
      },
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_cfg2",
      restoreWorld: false,
      restoreConfig: true,
      safetySnapshot: false,
    });
    await h(ctx);
    assert.equal(recreateArgs!.allowUnsafeVersionDowngrade, false);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("config-only restore applies config and leaves the world untouched", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({ manifest: { id: "snap_cfg", kind: "config", server: fullServer } });
  try {
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      extractor: fakeExtractor,
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_cfg",
      restoreWorld: false,
      restoreConfig: true,
      safetySnapshot: true,
    });
    await h(ctx);

    assert.equal(stubs.calls.stop, 0, "no stop: the world is not touched");
    assert.equal(stubs.calls.recreate, 1);
    assert.ok(
      existsSync(join(s.dataDir, "world", "ORIGINAL")),
      "the current world keeps playing",
    );
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("restore strips Beacon-owned env keys from the config patch (old-build snapshot)", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  // A snapshot captured by an older build, whose allowlist still carried the
  // enforced invariants, folded them (and a protected key) into managedEnv.
  // The recreate guard hard-rejects these — "Beacon-managed identity and
  // access settings can't be changed here" — so they must be dropped before
  // the patch reaches recreate, or a DR restore from the remote repo bounces.
  const legacyServer: SnapshotManifest["server"] = {
    loaderId: "fabric",
    loaderLabel: "Fabric",
    mcVersion: "1.21.4",
    managedEnv: {
      TYPE: "FABRIC",
      VERSION: "1.21.4",
      MODRINTH_PROJECTS: "create",
      ONLINE_MODE: "TRUE",
      ENABLE_WHITELIST: "TRUE",
      ENFORCE_WHITELIST: "TRUE",
      REMOVE_OLD_MODS: "TRUE",
      EULA: "TRUE",
    },
    mods: [{ provider: "modrinth", slug: "create", versionId: null }],
  };
  const s = scene({
    manifest: { id: "snap_legacy", kind: "config", server: legacyServer },
  });
  try {
    let captured: Record<string, string> | undefined;
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      ...stubs,
      recreateHandler: async (rctx) => {
        stubs.calls.recreate += 1;
        captured = (rctx.args as { envOverrides?: Record<string, string> })
          .envOverrides;
        return {};
      },
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_legacy",
      restoreWorld: false,
      restoreConfig: true,
      safetySnapshot: false,
    });
    await h(ctx);

    assert.ok(captured, "recreate received an env patch");
    // The loadout/config keys survive the strip.
    assert.equal(captured!.TYPE, "FABRIC");
    assert.equal(captured!.VERSION, "1.21.4");
    assert.equal(captured!.MODRINTH_PROJECTS, "create");
    // Every enforced/protected key is gone — each would have tripped the guard.
    for (const k of [
      "ONLINE_MODE",
      "ENABLE_WHITELIST",
      "ENFORCE_WHITELIST",
      "REMOVE_OLD_MODS",
      "EULA",
    ]) {
      assert.ok(!(k in captured!), `${k} stripped from the restore patch`);
    }
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("world-only restore swaps the world and starts without a recreate", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: { id: "snap_w", server: fullServer, world: fullWorld("snap_w") },
    withArchive: true,
  });
  try {
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      extractor: fakeExtractor,
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_w",
      restoreWorld: true,
      restoreConfig: false,
      safetySnapshot: false,
    });
    await h(ctx);

    assert.equal(stubs.calls.safety, 0, "safety snapshot skipped");
    assert.equal(stubs.calls.recreate, 0, "no config change: no recreate");
    assert.equal(stubs.calls.start, 1, "the container is started back up");
    assert.ok(existsSync(join(s.dataDir, "world", "RESTORED")));
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

// ---- rollback ----

test("a failed extraction rolls the world swap back", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: { id: "snap_f", server: fullServer, world: fullWorld("snap_f") },
    withArchive: true,
  });
  try {
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      extractor: async () => {
        throw new Error("corrupt archive");
      },
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_f",
      restoreWorld: true,
      restoreConfig: false,
      safetySnapshot: false,
    });
    await assert.rejects(h(ctx), /corrupt archive/);
    // The original world is back; no recreate/start ran.
    assert.ok(
      existsSync(join(s.dataDir, "world", "ORIGINAL")),
      "the live world was rolled back",
    );
    assert.equal(stubs.calls.start, 0);
    assert.deepEqual(mkdtempLeftovers(s.dataDir), []);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("a failed recreate rolls the world swap back", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: { id: "snap_r", server: fullServer, world: fullWorld("snap_r") },
    withArchive: true,
  });
  try {
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      extractor: fakeExtractor,
      clearMapOutput: async () => {},
      ...stubs,
      recreateHandler: async () => {
        throw new Error("container failed healthcheck");
      },
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_r",
      restoreWorld: true,
      restoreConfig: true,
      safetySnapshot: false,
    });
    await assert.rejects(h(ctx), /healthcheck/);
    assert.ok(
      existsSync(join(s.dataDir, "world", "ORIGINAL")),
      "the world swap was rolled back after the recreate failed",
    );
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

// Lists any `*.bak-*` leftover directories under dataDir.
function mkdtempLeftovers(dataDir: string): string[] {
  return readdirSync(dataDir).filter((n) => n.includes(".bak-"));
}

test("config restore reconciles the active loadout to the restored config", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: { id: "snap_cfg", kind: "config", server: fullServer },
  });
  try {
    // Active loadout starts on a *different* config than the snapshot.
    const lo = saveLoadout(db, {
      name: "Live",
      description: null,
      worldName: "world",
      env: { TYPE: "PAPER", VERSION: "1.20.1" },
      modsEnv: "",
      createdByUserId: null,
    });
    setActiveLoadoutId(db, lo.id);

    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_cfg",
      restoreWorld: false,
      restoreConfig: true,
      safetySnapshot: false,
    });
    await h(ctx);

    // The active loadout now mirrors the snapshot (no leftover drift).
    const updated = getLoadout(db, lo.id)!;
    assert.equal(updated.env.TYPE, "FABRIC");
    assert.equal(updated.env.VERSION, "1.21.4");
    assert.equal(updated.modsEnv, "create");
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("reconcileLoadout:false leaves the active loadout untouched", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: { id: "snap_cfg", kind: "config", server: fullServer },
  });
  try {
    const lo = saveLoadout(db, {
      name: "Live",
      description: null,
      worldName: "world",
      env: { TYPE: "PAPER", VERSION: "1.20.1" },
      modsEnv: "",
      createdByUserId: null,
    });
    setActiveLoadoutId(db, lo.id);

    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_cfg",
      restoreWorld: false,
      restoreConfig: true,
      safetySnapshot: false,
      reconcileLoadout: false,
    });
    await h(ctx);

    const updated = getLoadout(db, lo.id)!;
    assert.equal(updated.env.TYPE, "PAPER", "loadout left as-is");
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

// ---- restic engine ----

function resticWorld(id: string, paths = ["world"]): SnapshotManifest["world"] {
  return {
    engine: "restic",
    levelName: "world",
    archiveName: `${id}.data.tar.gz`,
    archivePaths: paths,
    excludes: [],
    sizeBytes: 100,
    resticSnapshotId: "deadbeefcafe",
    repoId: "local",
    deltaBytes: 40,
    dataVersion: null,
    versionName: null,
  };
}

// A fake materializer that emulates restic restoring the captured paths into a
// staging dir and returns the root whose children are those rel paths.
const fakeResticMaterialize: ResticMaterialize = async ({ stagingDir }) => {
  const root = join(stagingDir, "materialized");
  mkdirSync(join(root, "world"), { recursive: true });
  writeFileSync(join(root, "world", "RESTORED"), "from-restic");
  return root;
};

test("restic-engine restore swaps the world in from the staging dir", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: { id: "snap_res", server: fullServer, world: resticWorld("snap_res") },
    // No tar archive on disk: the restic repo is the source of truth.
  });
  try {
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      resticMaterialize: fakeResticMaterialize,
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_res",
      restoreWorld: true,
      restoreConfig: false,
      safetySnapshot: false,
    });
    await h(ctx);

    assert.ok(
      existsSync(join(s.dataDir, "world", "RESTORED")),
      "the restic-restored world is in place",
    );
    assert.ok(
      !existsSync(join(s.dataDir, "world", "ORIGINAL")),
      "the original world was swapped out",
    );
    assert.equal(stubs.calls.start, 1, "world-only restore restarts the server");
    // Staging + aside dirs are cleaned up on success.
    assert.deepEqual(mkdtempLeftovers(s.dataDir), []);
    assert.equal(
      readdirSync(s.dataDir).some((n) => n.startsWith(".restore-staging")),
      false,
      "the restic staging dir was removed",
    );
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("remote restore uses the inline manifest + remote source (fresh-host DR)", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: { id: "snap_rem", server: fullServer, world: resticWorld("snap_rem") },
  });
  try {
    // The inline manifest stands in for the one downloaded from the bucket.
    const inline = JSON.parse(
      readFileSync(join(s.backupsDir, "snap_rem.snapshot.json"), "utf8"),
    ) as SnapshotManifest;

    let materializeInput: { sourceRemoteId?: string; beaconId?: string } | null =
      null;
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      resticMaterialize: async (input) => {
        materializeInput = input;
        return fakeResticMaterialize(input);
      },
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_rem",
      restoreWorld: true,
      restoreConfig: false,
      safetySnapshot: false,
      manifest: inline,
      sourceRemoteId: "remote-1",
    });
    await h(ctx);

    assert.equal(materializeInput!.sourceRemoteId, "remote-1");
    assert.equal(materializeInput!.beaconId, "snap_rem");
    assert.ok(existsSync(join(s.dataDir, "world", "RESTORED")));
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

test("restic-engine restore rolls back when materialize fails", async () => {
  const { db, cleanup: dbCleanup } = withDb();
  const s = scene({
    manifest: { id: "snap_bad", server: fullServer, world: resticWorld("snap_bad") },
  });
  try {
    const stubs = stubHandlers();
    const h = makeSnapshotRestoreHandler({
      dataDir: s.dataDir,
      backupsDir: s.backupsDir,
      resticMaterialize: async () => {
        throw new Error("repo unreachable");
      },
      clearMapOutput: async () => {},
      ...stubs,
    });
    const { ctx } = harness(db, {
      snapshotId: "snap_bad",
      restoreWorld: true,
      restoreConfig: false,
      safetySnapshot: false,
    });
    await assert.rejects(h(ctx), /repo unreachable/);
    assert.ok(
      existsSync(join(s.dataDir, "world", "ORIGINAL")),
      "the live world is intact after a failed restic restore",
    );
    assert.deepEqual(mkdtempLeftovers(s.dataDir), []);
  } finally {
    s.cleanup();
    dbCleanup();
  }
});

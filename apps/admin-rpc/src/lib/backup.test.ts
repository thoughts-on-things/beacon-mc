import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  backupStamp,
  deleteSnapshotFiles,
  listSnapshots,
  makeBackupCreateHandler,
  mergeUploadResults,
  pruneBackups,
  snapshotId,
  uploadToRemotes,
  type BackupArchiver,
  type BackupRemoteUploader,
} from "./backup.js";
import {
  parseSnapshotManifest,
  type SnapshotManifest,
} from "@beacon/shared/snapshot-manifest";
import type { BackupRemote } from "@beacon/shared/backup-remotes-service";
import type { CommandRunner } from "./server/index.js";
import { fakeServer } from "../test-support/fake-server.js";
import type { OperationContext, OperationHandler } from "./operations-executor.js";
import { writeWorldLevelDat } from "./level-dat-fixture.js";

const consoleControl = (run: CommandRunner) => fakeServer(run).control;

// ---- backupStamp / snapshotId ----

test("backupStamp formats a UTC timestamp safe for filenames", () => {
  const d = new Date(Date.UTC(2026, 4, 15, 13, 24, 5));
  assert.equal(backupStamp(d), "20260515-132405");
});

test("backupStamp zero-pads every field", () => {
  const d = new Date(Date.UTC(2026, 0, 3, 4, 5, 6));
  assert.equal(backupStamp(d), "20260103-040506");
});

test("snapshotId prefixes the stamp", () => {
  assert.equal(snapshotId(new Date(Date.UTC(2026, 4, 15, 13, 24, 5))), "snap_20260515-132405");
});

// ---- harness ----

type Harness = {
  ctx: OperationContext;
  phases: string[];
  logs: { level: string; message: string }[];
};

function harness(args: unknown = {}): Harness {
  const phases: string[] = [];
  const logs: { level: string; message: string }[] = [];
  const ctx = {
    operationId: "op-test",
    args,
    phase: (label: string) => {
      phases.push(label);
    },
    log: (level: string, message: string) => {
      logs.push({ level, message });
    },
    host: { shareFiles: async () => {} } as never,
    server: {} as never,
    db: {} as never,
    sleep: async () => {},
  } as unknown as OperationContext;
  return { ctx, phases, logs };
}

// Creates a dataDir containing a `world` directory plus an empty
// backupsDir, and returns a cleanup function.
function tempDirs(): { dataDir: string; backupsDir: string; cleanup: () => void } {
  const dataDir = mkdtempSync(join(tmpdir(), "snap-data-"));
  const backupsDir = mkdtempSync(join(tmpdir(), "snap-out-"));
  mkdirSync(join(dataDir, "world"));
  return {
    dataDir,
    backupsDir,
    cleanup: () => {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(backupsDir, { recursive: true, force: true });
    },
  };
}

// ---- listSnapshots ----

const STUB_SERVER: SnapshotManifest["server"] = {
  loaderId: "paper",
  loaderLabel: "Paper",
  mcVersion: "1.21.4",
  managedEnv: {},
  mods: [],
};

function seedManifest(dir: string, m: Partial<SnapshotManifest> & { id: string }): void {
  const manifest: SnapshotManifest = {
    schemaVersion: 1,
    id: m.id,
    name: m.name ?? null,
    note: m.note ?? null,
    kind: m.kind ?? "full",
    trigger: m.trigger ?? "manual",
    pinned: m.pinned ?? false,
    createdAt: m.createdAt ?? 1000,
    createdByUserId: null,
    operationId: null,
    beaconVersion: null,
    server: m.server ?? STUB_SERVER,
    world: m.world ?? null,
    integrity: m.integrity ?? null,
    uploads: [],
  };
  writeFileSync(join(dir, `${m.id}.snapshot.json`), JSON.stringify(manifest));
}

test("listSnapshots reads manifest sidecars newest-first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "snap-list-"));
  try {
    seedManifest(dir, { id: "snap_a", kind: "config", createdAt: 1000 });
    seedManifest(dir, { id: "snap_c", kind: "config", createdAt: 3000 });
    seedManifest(dir, { id: "snap_b", kind: "config", createdAt: 2000 });
    const snaps = await listSnapshots(dir);
    assert.deepEqual(
      snaps.map((s) => s.manifest.id),
      ["snap_c", "snap_b", "snap_a"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSnapshots ignores stray bare tarballs without a manifest sidecar", async () => {
  const dir = mkdtempSync(join(tmpdir(), "snap-list-"));
  try {
    writeFileSync(join(dir, "world-20260101-000000.tar.gz"), "stray");
    const snaps = await listSnapshots(dir);
    assert.equal(snaps.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSnapshots pairs a modern archive to its manifest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "snap-list-"));
  try {
    writeFileSync(join(dir, "snap_x.data.tar.gz"), "world-bytes");
    seedManifest(dir, {
      id: "snap_x",
      world: {
        engine: "tar",
        levelName: "world",
        archiveName: "snap_x.data.tar.gz",
        archivePaths: ["world"],
        excludes: [],
        sizeBytes: 11,
        resticSnapshotId: null,
        repoId: null,
        deltaBytes: null,
        dataVersion: null,
        versionName: null,
      },
    });
    const snaps = await listSnapshots(dir);
    assert.equal(snaps.length, 1, "archive + manifest are one snapshot");
    assert.equal(snaps[0]!.archivePresent, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSnapshots ignores sidecars whose id does not match the file name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "snap-list-"));
  try {
    seedManifest(dir, { id: "snap_real", kind: "config" });
    const manifest = JSON.parse(
      readFileSync(join(dir, "snap_real.snapshot.json"), "utf8"),
    );
    manifest.id = "snap_other";
    writeFileSync(
      join(dir, "snap_real.snapshot.json"),
      JSON.stringify(manifest),
    );
    assert.deepEqual(await listSnapshots(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSnapshots rejects manifests with path-shaped archive metadata", async () => {
  const dir = mkdtempSync(join(tmpdir(), "snap-list-"));
  try {
    seedManifest(dir, {
      id: "snap_bad",
      world: {
        engine: "tar",
        levelName: "world",
        archiveName: "../outside.tar.gz",
        archivePaths: ["../world"],
        excludes: [],
        sizeBytes: 1,
        resticSnapshotId: null,
        repoId: null,
        deltaBytes: null,
        dataVersion: null,
        versionName: null,
      },
    });
    writeFileSync(join(dir, "outside.tar.gz"), "do-not-touch");
    assert.deepEqual(await listSnapshots(dir), []);
    assert.ok(existsSync(join(dir, "outside.tar.gz")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSnapshots returns an empty list for a missing directory", async () => {
  assert.deepEqual(await listSnapshots(join(tmpdir(), "nope-zzz")), []);
});

// ---- makeBackupCreateHandler: full snapshots ----

test("full snapshot runs save-off → flush → archive → save-on and writes a manifest", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    const commands: string[] = [];
    const archiver: BackupArchiver = async ({ outPath, paths }) => {
      assert.ok(paths.includes("world"));
      writeFileSync(outPath, "fake-world-archive");
    };
    const handler: OperationHandler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver,
      control: consoleControl(async (cmd) => {
        commands.push(cmd);
        return "ok";
      }),
    });

    const { ctx, phases } = harness({ kind: "full", trigger: "manual" });
    const manifest = (await handler(ctx)) as SnapshotManifest;

    assert.deepEqual(commands, ["save-off", "save-all flush", "save-on"]);
    assert.ok(phases.includes("archiving"));
    assert.ok(phases.includes("writing-manifest"));
    assert.equal(manifest.kind, "full");
    assert.ok(manifest.world, "full snapshot records a world facet");
    assert.equal(manifest.world!.sizeBytes, "fake-world-archive".length);
    assert.ok(existsSync(join(backupsDir, manifest.world!.archiveName)));
    // Sidecar written and parseable.
    const sidecar = parseSnapshotManifest(
      readFileSync(join(backupsDir, `${manifest.id}.snapshot.json`), "utf8"),
    );
    assert.equal(sidecar?.id, manifest.id);
  } finally {
    cleanup();
  }
});

test("full snapshot records the world's real version read from level.dat", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    // The world physically carries 26.2 regardless of what any env says.
    writeWorldLevelDat(dataDir, "world", {
      versionName: "26.2",
      dataVersion: 4189,
    });
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async ({ outPath }) => writeFileSync(outPath, "fake"),
      control: consoleControl(async () => "ok"),
    });
    const { ctx } = harness({ kind: "full", trigger: "manual" });
    const manifest = (await handler(ctx)) as SnapshotManifest;

    assert.equal(manifest.world!.versionName, "26.2");
    assert.equal(manifest.world!.dataVersion, 4189);
    // Round-trips through the sidecar (schema v3).
    const sidecar = parseSnapshotManifest(
      readFileSync(join(backupsDir, `${manifest.id}.snapshot.json`), "utf8"),
    );
    assert.equal(sidecar?.world?.versionName, "26.2");
    assert.equal(sidecar?.world?.dataVersion, 4189);
  } finally {
    cleanup();
  }
});

test("full snapshot also archives config/ when it exists", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    mkdirSync(join(dataDir, "config"));
    let archivedPaths: string[] = [];
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async ({ outPath, paths }) => {
        archivedPaths = paths;
        writeFileSync(outPath, "x");
      },
      control: consoleControl(async () => "ok"),
    });
    const manifest = (await handler(harness().ctx)) as SnapshotManifest;
    assert.deepEqual(archivedPaths.sort(), ["config", "world"]);
    assert.deepEqual(manifest.world!.archivePaths.sort(), ["config", "world"]);
  } finally {
    cleanup();
  }
});

test("full snapshot forwards getExcludes to the archiver and records them on the facet", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    const excludes = ["**/DistantHorizons.sqlite*", "**/session.lock"];
    let archivedExcludes: string[] | undefined;
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async ({ outPath, excludes: ex }) => {
        archivedExcludes = ex;
        writeFileSync(outPath, "x");
      },
      getExcludes: () => excludes,
      control: consoleControl(async () => "ok"),
    });
    const manifest = (await handler(harness().ctx)) as SnapshotManifest;
    // The excludes reach tar…
    assert.deepEqual(archivedExcludes, excludes);
    // …and are recorded on the manifest so the snapshot is honest about what it
    // omitted.
    assert.deepEqual(manifest.world!.excludes, excludes);
  } finally {
    cleanup();
  }
});

test("config snapshot skips the world entirely", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    const commands: string[] = [];
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async () => {
        throw new Error("archiver must not run for a config snapshot");
      },
      control: consoleControl(async (cmd) => {
        commands.push(cmd);
        return "ok";
      }),
    });
    const { ctx, phases } = harness({ kind: "config" });
    const manifest = (await handler(ctx)) as SnapshotManifest;
    assert.equal(manifest.kind, "config");
    assert.equal(manifest.world, null);
    assert.deepEqual(commands, [], "no save-dance for a config snapshot");
    assert.ok(phases.includes("capturing-config"));
    assert.ok(existsSync(join(backupsDir, `${manifest.id}.snapshot.json`)));
  } finally {
    cleanup();
  }
});

test("full snapshot archives directly when the server is unreachable", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    const commands: string[] = [];
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async ({ outPath }) => writeFileSync(outPath, "offline"),
      control: consoleControl(async (cmd) => {
        commands.push(cmd);
        throw new Error("connect ECONNREFUSED");
      }),
    });
    const { ctx, logs } = harness();
    const manifest = (await handler(ctx)) as SnapshotManifest;
    assert.deepEqual(commands, ["save-off"]);
    assert.equal(manifest.world!.sizeBytes, "offline".length);
    assert.ok(
      logs.some((l) => l.level === "warn" && /could not pause autosave/.test(l.message)),
    );
  } finally {
    cleanup();
  }
});

// Root ignores permission bits, so chmod can't make the dir unwritable for it —
// the probe under test would pass and the assertion would be meaningless.
const runningAsRoot = typeof process.getuid === "function" && process.getuid() === 0;

test(
  "full snapshot fails before save-off when backups dir is not writable",
  // Windows doesn't enforce POSIX directory write permissions, so the
  // chmod-based non-writable setup can't be reproduced there. admin-rpc runs
  // on Linux; this passes in CI.
  {
    skip:
      runningAsRoot ||
      (process.platform === "win32" &&
        "backups dir can't be made non-writable on Windows"),
  },
  async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    chmodSync(backupsDir, 0o555);
    const commands: string[] = [];
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async () => {
        throw new Error("archiver should not run");
      },
      control: consoleControl(async (cmd) => {
        commands.push(cmd);
        return "ok";
      }),
    });
    await assert.rejects(handler(harness().ctx), /backups directory is not writable/);
    assert.deepEqual(commands, []);
  } finally {
    chmodSync(backupsDir, 0o755);
    cleanup();
  }
});

test("full snapshot restores autosave and fails cleanly when the archive fails", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    const commands: string[] = [];
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async ({ outPath }) => {
        writeFileSync(outPath, "partial");
        throw new Error("disk full");
      },
      control: consoleControl(async (cmd) => {
        commands.push(cmd);
        return "ok";
      }),
    });
    await assert.rejects(handler(harness().ctx), /snapshot archive failed: disk full/);
    assert.deepEqual(commands, ["save-off", "save-all flush", "save-on"]);
    assert.deepEqual(await listSnapshots(backupsDir), [], "partial archive cleaned up");
  } finally {
    cleanup();
  }
});

test("full snapshot surfaces a save-on failure after a successful archive", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async ({ outPath }) => writeFileSync(outPath, "good"),
      control: consoleControl(async (cmd) => {
        if (cmd === "save-on") throw new Error("connection dropped");
        return "ok";
      }),
    });
    await assert.rejects(handler(harness().ctx), /failed to re-enable autosave/);
  } finally {
    cleanup();
  }
});

test("full snapshot fails fast when the world directory is missing", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "snap-noworld-"));
  const backupsDir = mkdtempSync(join(tmpdir(), "snap-out-"));
  try {
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async () => {},
      control: consoleControl(async () => "ok"),
    });
    await assert.rejects(handler(harness().ctx), /world directory not found/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(backupsDir, { recursive: true, force: true });
  }
});

// ---- uploadToRemotes ----

function s3Remote(overrides: Partial<BackupRemote> = {}): BackupRemote {
  return {
    id: "remote-1",
    label: "Backblaze",
    enabled: true,
    prefix: "world",
    provider: "Other",
    bucket: "mc-backups",
    region: "",
    endpoint: "https://s3.example.com",
    accessKeyId: "AK",
    secretAccessKey: "SK",
    ...overrides,
  };
}

test("uploadToRemotes skips the phase when no remotes are enabled", async () => {
  const { ctx, phases } = harness();
  const results = await uploadToRemotes(
    ctx,
    [s3Remote({ enabled: false })],
    async () => {
      throw new Error("should not be called");
    },
    [{ localPath: "/tmp/a.tar.gz", fileName: "a.tar.gz" }],
  );
  assert.deepEqual(results, []);
  assert.ok(!phases.includes("uploading"));
});

test("uploadToRemotes uploads every file to each enabled remote", async () => {
  const { ctx } = harness();
  const calls: string[] = [];
  const uploader: BackupRemoteUploader = async ({ remote, fileName }) => {
    calls.push(`${remote.id}:${fileName}`);
  };
  const results = await uploadToRemotes(
    ctx,
    [s3Remote({ id: "a" }), s3Remote({ id: "b", enabled: false })],
    uploader,
    [
      { localPath: "/tmp/x.data.tar.gz", fileName: "x.data.tar.gz" },
      { localPath: "/tmp/x.snapshot.json", fileName: "x.snapshot.json" },
    ],
  );
  assert.deepEqual(calls, ["a:x.data.tar.gz", "a:x.snapshot.json"]);
  assert.equal(results.length, 1);
  assert.ok(results[0]!.ok);
});

test("uploadToRemotes records a failed upload as a warning, not a throw", async () => {
  const { ctx, logs } = harness();
  const uploader: BackupRemoteUploader = async ({ remote }) => {
    if (remote.id === "bad") throw new Error("403 forbidden");
  };
  const results = await uploadToRemotes(
    ctx,
    [s3Remote({ id: "bad", label: "Bad" }), s3Remote({ id: "good", label: "Good" })],
    uploader,
    [{ localPath: "/tmp/x.tar.gz", fileName: "x.tar.gz" }],
  );
  assert.equal(results.find((r) => r.remoteId === "bad")?.ok, false);
  assert.equal(results.find((r) => r.remoteId === "good")?.ok, true);
  assert.ok(logs.some((l) => l.level === "warn" && l.message.includes("403 forbidden")));
  assert.ok(!logs.some((l) => l.level === "error"));
});

// ---- pruneBackups ----

// A keep-last-N retention policy with the GFS tiers off.
function keepLast(n: number) {
  return { keepLast: n, keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 };
}

function seedFullSnapshot(
  dir: string,
  id: string,
  createdAt: number,
  extra: Partial<SnapshotManifest> = {},
): void {
  writeFileSync(join(dir, `${id}.data.tar.gz`), "world");
  seedManifest(dir, {
    id,
    createdAt,
    kind: "full",
    world: {
      engine: "tar",
      levelName: "world",
      archiveName: `${id}.data.tar.gz`,
      archivePaths: ["world"],
      excludes: [],
      sizeBytes: 5,
      resticSnapshotId: null,
      repoId: null,
      deltaBytes: null,
      dataVersion: null,
      versionName: null,
    },
    ...extra,
  });
}

test("pruneBackups keeps the newest N full snapshots and removes the rest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prune-"));
  try {
    seedFullSnapshot(dir, "snap_a", 1000);
    seedFullSnapshot(dir, "snap_b", 2000);
    seedFullSnapshot(dir, "snap_c", 3000);
    seedFullSnapshot(dir, "snap_d", 4000);
    const deleted = await pruneBackups(dir, keepLast(2));
    assert.deepEqual(deleted.sort(), ["snap_a", "snap_b"]);
    assert.deepEqual(
      (await listSnapshots(dir)).map((s) => s.manifest.id),
      ["snap_d", "snap_c"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pruneBackups never prunes config, pinned, or pre-* snapshots", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prune-"));
  try {
    seedManifest(dir, { id: "snap_cfg", kind: "config", createdAt: 1000 });
    seedFullSnapshot(dir, "snap_pin", 2000, { pinned: true });
    seedFullSnapshot(dir, "snap_pre", 3000, { trigger: "pre-restore" });
    seedFullSnapshot(dir, "snap_x", 4000);
    seedFullSnapshot(dir, "snap_y", 5000);
    // keep-last 1: only plain full snapshots are prunable; snap_y is newest.
    const deleted = await pruneBackups(dir, keepLast(1));
    assert.deepEqual(deleted, ["snap_x"]);
    const left = (await listSnapshots(dir)).map((s) => s.manifest.id).sort();
    assert.deepEqual(left, ["snap_cfg", "snap_pin", "snap_pre", "snap_y"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pruneBackups with an empty policy keeps everything", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prune-"));
  try {
    seedFullSnapshot(dir, "snap_a", 1000);
    seedFullSnapshot(dir, "snap_b", 2000);
    assert.deepEqual(await pruneBackups(dir, keepLast(0)), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- deleteSnapshotFiles ----

test("deleteSnapshotFiles removes the archive and the sidecar", async () => {
  const dir = mkdtempSync(join(tmpdir(), "del-"));
  try {
    seedFullSnapshot(dir, "snap_a", 1000);
    const listing = (await listSnapshots(dir))[0]!;
    await deleteSnapshotFiles(dir, listing.manifest);
    assert.deepEqual(await listSnapshots(dir), []);
    assert.ok(!existsSync(join(dir, "snap_a.data.tar.gz")));
    assert.ok(!existsSync(join(dir, "snap_a.snapshot.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// retention runs as part of the handler
test("full snapshot prunes to the retention limit after writing", async () => {
  const { dataDir, backupsDir, cleanup } = tempDirs();
  try {
    seedFullSnapshot(backupsDir, "snap_old1", 1000);
    seedFullSnapshot(backupsDir, "snap_old2", 2000);
    seedFullSnapshot(backupsDir, "snap_old3", 3000);
    const handler = makeBackupCreateHandler({
      dataDir,
      backupsDir,
      archiver: async ({ outPath }) => writeFileSync(outPath, "x"),
      control: consoleControl(async () => "ok"),
      getRetentionPolicy: () => keepLast(2),
    });
    const manifest = (await handler(harness().ctx)) as SnapshotManifest;
    const remaining = (await listSnapshots(backupsDir)).map((s) => s.manifest.id);
    assert.equal(remaining.length, 2, "pruned down to the retention limit");
    assert.ok(remaining.includes(manifest.id), "the just-created snapshot is kept");
  } finally {
    cleanup();
  }
});

// ---- mergeUploadResults ----

test("mergeUploadResults degrades a remote whose sidecar upload failed", () => {
  const copy = [
    { remoteId: "r1", label: "R2", ok: true, message: "copied (restic)" },
    { remoteId: "r2", label: "B2", ok: true, message: "copied (restic)" },
  ];
  const sidecar = [
    { remoteId: "r1", label: "R2", ok: true, message: "uploaded" },
    { remoteId: "r2", label: "B2", ok: false, message: "timeout" },
  ];
  const merged = mergeUploadResults(copy, sidecar);
  assert.equal(merged.find((m) => m.remoteId === "r1")!.ok, true);
  const r2 = merged.find((m) => m.remoteId === "r2")!;
  assert.equal(r2.ok, false, "copied but manifest failed ⇒ not protected");
  assert.match(r2.message, /manifest upload failed/);
});

test("mergeUploadResults keeps a copy failure as the reason", () => {
  const copy = [{ remoteId: "r1", label: "R2", ok: false, message: "copy failed" }];
  const sidecar = [{ remoteId: "r1", label: "R2", ok: true, message: "uploaded" }];
  const merged = mergeUploadResults(copy, sidecar);
  assert.equal(merged[0]!.ok, false);
  assert.equal(merged[0]!.message, "copy failed");
});

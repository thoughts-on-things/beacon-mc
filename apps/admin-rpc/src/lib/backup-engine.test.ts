import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import {
  getBackupEngineConfig,
  setBackupEngineConfig,
} from "@beacon/shared/backup-engine-service";
import { Restic, type ResticRunner, type ResticRunResult } from "./restic.js";
import {
  makeResticForgetter,
  makeResticRemoteForgetter,
  makeResticConfigRepairer,
  makeWorldCapturer,
  remoteResticRepo,
  resetResticHealthCache,
} from "./backup-engine.js";
import type { WorldCapturer } from "./backup.js";
import type { BackupRemote } from "@beacon/shared/backup-remotes-service";
import { beaconSnapshotTag } from "./restic.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "engine-db-"));
  runMigrations(join(dir, "db.sqlite"));
  const db = createDb(join(dir, "db.sqlite"));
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

// A tar capturer that records it was used and returns a tar-engine facet.
function markerTar(): { capturer: WorldCapturer; used: () => number } {
  let n = 0;
  return {
    used: () => n,
    capturer: async ({ levelName }) => {
      n += 1;
      return {
        engine: "tar",
        levelName,
        archiveName: "x.data.tar.gz",
        archivePaths: ["world"],
        excludes: [],
        sizeBytes: 1,
        resticSnapshotId: null,
        repoId: null,
        deltaBytes: null,
        dataVersion: null,
        versionName: null,
      };
    },
  };
}

const input = {
  dataDir: "/mc-data",
  backupsDir: "/backups",
  paths: ["world", "config"],
  snapshotId: "snap_1",
  levelName: "world",
  log: () => {},
};

const ok = (stdout = ""): ResticRunResult => ({ stdout, stderr: "", code: 0 });

// Builds a fake restic that answers version/init/backup by argv[0].
function fakeRestic(available: boolean): Restic {
  const run: ResticRunner = async (args) => {
    if (args[0] === "version") {
      return available
        ? ok("restic 0.18.0\n")
        : { stdout: "", stderr: "not found", code: 127 };
    }
    if (args[0] === "init") return ok();
    if (args[0] === "backup") {
      return ok(
        JSON.stringify({
          message_type: "summary",
          snapshot_id: "abc",
          data_added: 10,
          total_bytes_processed: 200,
        }),
      );
    }
    return ok();
  };
  return new Restic(run);
}

test("capturer uses tar when the engine config pins tar", async () => {
  const { db, cleanup } = withDb();
  resetResticHealthCache();
  try {
    setBackupEngineConfig(db, { engine: "tar", encrypted: false });
    const tar = markerTar();
    const capture = makeWorldCapturer({
      db,
      backupsDir: "/backups",
      restic: fakeRestic(true),
      tarCapturer: tar.capturer,
    });
    const world = await capture(input);
    assert.equal(world!.engine, "tar");
    assert.equal(tar.used(), 1);
  } finally {
    cleanup();
  }
});

test("capturer uses restic when configured and the binary is available", async () => {
  const { db, cleanup } = withDb();
  resetResticHealthCache();
  try {
    setBackupEngineConfig(db, { engine: "restic", encrypted: false });
    const tar = markerTar();
    const capture = makeWorldCapturer({
      db,
      backupsDir: "/backups",
      restic: fakeRestic(true),
      tarCapturer: tar.capturer,
    });
    const world = await capture(input);
    assert.equal(world!.engine, "restic");
    assert.equal(world!.resticSnapshotId, "abc");
    assert.equal(world!.deltaBytes, 10);
    assert.equal(world!.sizeBytes, 200);
    assert.equal(world!.repoId, "local");
    assert.equal(tar.used(), 0, "tar was not used");
  } finally {
    cleanup();
  }
});

test("capturer refuses an existing repo that the current config cannot unlock", async () => {
  const { db, cleanup } = withDb();
  resetResticHealthCache();
  try {
    const calls: string[][] = [];
    const run: ResticRunner = async (args) => {
      calls.push(args);
      if (args[0] === "version") return ok("restic 0.18.0\n");
      if (args[0] === "init") {
        return { stdout: "", stderr: "Fatal: config already exists", code: 1 };
      }
      if (args[0] === "snapshots") {
        return { stdout: "", stderr: "wrong password or no key found", code: 12 };
      }
      if (args[0] === "backup") {
        throw new Error("backup should not run with an unopenable repo");
      }
      return ok();
    };
    const tar = markerTar();
    const capture = makeWorldCapturer({
      db,
      backupsDir: "/backups",
      restic: new Restic(run),
      tarCapturer: tar.capturer,
    });
    await assert.rejects(() => capture(input), /Repair access/);
    assert.deepEqual(
      calls.map((c) => c[0]),
      ["version", "init", "snapshots"],
    );
    assert.equal(tar.used(), 0);
  } finally {
    cleanup();
  }
});

test("repairer persists only credentials that unlock the existing repo", async () => {
  const { db, cleanup } = withDb();
  try {
    const calls: { args: string[]; env: Record<string, string> }[] = [];
    const run: ResticRunner = async (args, opts) => {
      calls.push({ args, env: opts.env });
      if (args[0] === "snapshots") return ok("[]");
      return ok();
    };
    const repair = makeResticConfigRepairer({
      db,
      backupsDir: "/backups",
      restic: new Restic(run),
    });
    const config = await repair({ encrypted: true, password: "old-secret" });
    assert.equal(config.engine, "restic");
    assert.equal(config.encrypted, true);
    assert.equal(config.repoPassword, "old-secret");
    assert.equal(config.initialized, true);
    assert.equal(getBackupEngineConfig(db).repoPassword, "old-secret");
    assert.equal(calls[0]!.env.RESTIC_PASSWORD, "old-secret");
  } finally {
    cleanup();
  }
});

test("remoteResticRepo builds an s3 repo url + backend env per provider", () => {
  // AWS (no endpoint) → default host.
  const aws = remoteResticRepo(
    { endpoint: "", region: "us-east-1", bucket: "mc-backups", prefix: "server", accessKeyId: "AK", secretAccessKey: "SK" },
    "pw",
    true,
  );
  assert.equal(aws.location, "s3:s3.amazonaws.com/mc-backups/server/restic");
  assert.equal(aws.backendEnv!.AWS_ACCESS_KEY_ID, "AK");
  assert.equal(aws.backendEnv!.AWS_DEFAULT_REGION, "us-east-1");

  // R2/custom endpoint → scheme PRESERVED (restic needs it), slashes collapsed.
  const r2 = remoteResticRepo(
    { endpoint: "https://acct.r2.cloudflarestorage.com", region: "", bucket: "b", prefix: "/a//b/", accessKeyId: "AK", secretAccessKey: "SK" },
    "pw",
    true,
  );
  assert.equal(r2.location, "s3:https://acct.r2.cloudflarestorage.com/b/a/b/restic");
  assert.equal("AWS_DEFAULT_REGION" in r2.backendEnv!, false);

  // http endpoint (e.g. local MinIO) keeps http:// so restic doesn't force TLS.
  const minio = remoteResticRepo(
    { endpoint: "http://minio:9000", region: "", bucket: "b", prefix: "", accessKeyId: "AK", secretAccessKey: "SK" },
    "pw",
    true,
  );
  assert.equal(minio.location, "s3:http://minio:9000/b/restic");
});

test("forgetter only forgets local restic snapshots, batched", async () => {
  const { db, cleanup } = withDb();
  try {
    const forgotten: string[][] = [];
    const run: ResticRunner = async (args) => {
      if (args[0] === "forget") forgotten.push(args.slice(1).filter((a) => !a.startsWith("--")));
      return { stdout: "", stderr: "", code: 0 };
    };
    const forget = makeResticForgetter({ db, backupsDir: "/backups", restic: new Restic(run) });
    await forget([
      { engine: "restic", repoId: "local", resticSnapshotId: "r1" },
      { engine: "tar", repoId: null, resticSnapshotId: null },
      { engine: "restic", repoId: "local", resticSnapshotId: "r2" },
    ]);
    assert.deepEqual(forgotten, [["r1", "r2"]], "one batched forget of the local restic ids");
  } finally {
    cleanup();
  }
});

test("remote forgetter prunes expired remote ids by policy, keeping pinned/safety", async () => {
  const { db, cleanup } = withDb();
  try {
    setBackupEngineConfig(db, { engine: "restic", encrypted: false });
    const remote: BackupRemote = {
      id: "r1",
      label: "R2",
      enabled: true,
      provider: "Cloudflare",
      bucket: "b",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      region: "",
      prefix: "server",
      accessKeyId: "AK",
      secretAccessKey: "SK",
    };
    const day = 24 * 60 * 60 * 1000;
    const base = Date.UTC(2026, 5, 10, 12, 0, 0);
    // `restic copy` re-IDs snapshots, so the remote restic id differs from the
    // beacon id; the link is the `beacon-snap=` tag. snap_c is pinned/safety.
    const remoteSnaps = [
      { id: "R-a", beaconId: "snap_a", at: base - 4 * day },
      { id: "R-b", beaconId: "snap_b", at: base - 3 * day },
      { id: "R-c", beaconId: "snap_c", at: base - 2 * day }, // exempt
      { id: "R-d", beaconId: "snap_d", at: base - 1 * day },
      { id: "R-e", beaconId: "snap_e", at: base },
    ];

    const forgotten: string[][] = [];
    const run: ResticRunner = async (args) => {
      if (args[0] === "snapshots") {
        return ok(
          JSON.stringify(
            remoteSnaps.map((s) => ({
              id: s.id,
              short_id: s.id.slice(0, 4),
              time: new Date(s.at).toISOString(),
              tags: ["beacon", beaconSnapshotTag(s.beaconId)],
            })),
          ),
        );
      }
      if (args[0] === "forget") {
        forgotten.push(args.slice(1).filter((a) => !a.startsWith("--")));
      }
      return ok();
    };

    const forget = makeResticRemoteForgetter({
      db,
      backupsDir: "/backups",
      restic: new Restic(run),
      listRemotes: () => [remote],
    });
    // keep-last 2 → keep R-e, R-d; snap_c is exempt so R-c is never a candidate.
    await forget(
      { keepLast: 2, keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 },
      new Set(["snap_c"]),
    );
    assert.equal(forgotten.length, 1, "one batched forget on the remote");
    assert.deepEqual(
      [...forgotten[0]!].sort(),
      ["R-a", "R-b"],
      "expired-by-policy remote ids forgotten; pinned + newest kept",
    );
  } finally {
    cleanup();
  }
});

test("capturer falls back to tar when restic is selected but unavailable", async () => {
  const { db, cleanup } = withDb();
  resetResticHealthCache();
  try {
    setBackupEngineConfig(db, { engine: "restic", encrypted: false });
    const tar = markerTar();
    const capture = makeWorldCapturer({
      db,
      backupsDir: "/backups",
      restic: fakeRestic(false),
      tarCapturer: tar.capturer,
    });
    const world = await capture(input);
    assert.equal(world!.engine, "tar", "fell back to tar");
    assert.equal(tar.used(), 1);
  } finally {
    cleanup();
  }
});

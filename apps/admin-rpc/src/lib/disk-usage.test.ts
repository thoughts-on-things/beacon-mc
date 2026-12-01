import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  _resetDiskUsageCachesForTests,
  defaultBackupLister,
  filesystemSnapshotFromStatfs,
  getFilesystemUsage,
  getBackupSnapshot,
  getDirectorySize,
  parseDuOutput,
} from "./disk-usage.js";

test("parseDuOutput pulls the byte count from a `du -sb` line", () => {
  assert.equal(parseDuOutput("12345\t/mc-data\n"), 12345);
  assert.equal(parseDuOutput("0\t/empty\n"), 0);
});

test("parseDuOutput returns null on garbage", () => {
  assert.equal(parseDuOutput(""), null);
  assert.equal(parseDuOutput("not a number\n"), null);
});

test("getDirectorySize caches results within TTL and dedupes inflight callers", async () => {
  _resetDiskUsageCachesForTests();
  let calls = 0;
  const sizer = async () => {
    calls += 1;
    return 4096;
  };
  const fixedNow = 1_000_000;
  const [a, b] = await Promise.all([
    getDirectorySize("/p1", { now: () => fixedNow, sizer }),
    getDirectorySize("/p1", { now: () => fixedNow, sizer }),
  ]);
  assert.equal(a.sizeBytes, 4096);
  assert.equal(b.sizeBytes, 4096);
  // Single-flight: two concurrent calls share one sizer invocation.
  assert.equal(calls, 1);

  // Inside TTL: still cached, no new call.
  const c = await getDirectorySize("/p1", { now: () => fixedNow + 30_000, sizer });
  assert.equal(c.sizeBytes, 4096);
  assert.equal(calls, 1);

  // Outside TTL: new call.
  const d = await getDirectorySize("/p1", { now: () => fixedNow + 120_000, sizer });
  assert.equal(d.sizeBytes, 4096);
  assert.equal(calls, 2);
});

test("getDirectorySize propagates sizer failures and clears the inflight slot", async () => {
  _resetDiskUsageCachesForTests();
  let attempt = 0;
  const sizer = async () => {
    attempt += 1;
    if (attempt === 1) throw new Error("boom");
    return 99;
  };

  await assert.rejects(
    getDirectorySize("/p2", { now: () => 1, sizer }),
    /boom/,
  );

  // A failure must NOT poison the inflight map; subsequent callers retry.
  const ok = await getDirectorySize("/p2", { now: () => 2, sizer });
  assert.equal(ok.sizeBytes, 99);
});

test("defaultBackupLister totals files in a flat backups dir", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-backup-flat-"));
  try {
    writeFileSync(join(dir, "snap-2026-05-12.tar.gz"), Buffer.alloc(1024));
    writeFileSync(join(dir, "snap-2026-05-13.tar.gz"), Buffer.alloc(2048));
    // Dotfiles ignored.
    writeFileSync(join(dir, ".keep"), "");

    const result = await defaultBackupLister(dir);
    assert.equal(result.sizeBytes, 1024 + 2048);
    assert.equal(result.fileCount, 2);
    assert.ok(result.latestAt !== null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("defaultBackupLister descends into snapshot dirs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-backup-nested-"));
  try {
    const snap = join(dir, "snap-2026-05-13");
    mkdirSync(snap);
    writeFileSync(join(snap, "world.dat"), Buffer.alloc(4096));
    writeFileSync(join(snap, "MANIFEST"), Buffer.alloc(256));

    const result = await defaultBackupLister(dir);
    assert.equal(result.sizeBytes, 4096 + 256);
    assert.equal(result.fileCount, 1);
    assert.ok(result.latestAt !== null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Regression: a restic repository keeps its pack data nested several levels deep
// (`repo/data/XX/<pack>`). The old one-level walk only summed files directly
// inside `repo/`, so a multi-GB deduplicated repo read out as a few KB "on
// disk" — and made the dedup ratio (logical ÷ on-disk) absurd. The size must
// reflect the whole tree, while the top-level entry count stays small.
test("defaultBackupLister totals deeply-nested restic pack data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-backup-restic-"));
  try {
    // Per-snapshot sidecars sit beside the repo at the top level.
    writeFileSync(join(dir, "snap-2026-05-13.snapshot.json"), Buffer.alloc(512));
    writeFileSync(join(dir, "snap-2026-05-14.snapshot.json"), Buffer.alloc(512));

    // A restic repo: config at the root, packs two more levels down.
    const repo = join(dir, "repo");
    mkdirSync(repo);
    writeFileSync(join(repo, "config"), Buffer.alloc(155));
    const packDir = join(repo, "data", "ab");
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, "ab01pack"), Buffer.alloc(8 * 1024 * 1024));
    writeFileSync(join(packDir, "ab02pack"), Buffer.alloc(4 * 1024 * 1024));

    const result = await defaultBackupLister(dir);
    assert.equal(
      result.sizeBytes,
      512 + 512 + 155 + 8 * 1024 * 1024 + 4 * 1024 * 1024,
    );
    // Three top-level entries: two sidecars + the repo dir.
    assert.equal(result.fileCount, 3);
    assert.ok(result.latestAt !== null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("defaultBackupLister returns zeros when path is missing", async () => {
  const result = await defaultBackupLister("/this/does/not/exist-mc-test");
  assert.deepEqual(result, { sizeBytes: 0, fileCount: 0, latestAt: null });
});

test("getBackupSnapshot picks newest mtime as latestAt", async () => {
  _resetDiskUsageCachesForTests();
  const dir = mkdtempSync(join(tmpdir(), "mc-backup-mtime-"));
  try {
    const older = join(dir, "old.tar.gz");
    const newer = join(dir, "new.tar.gz");
    writeFileSync(older, Buffer.alloc(10));
    writeFileSync(newer, Buffer.alloc(10));
    // Force deterministic mtimes one hour apart.
    const tOlder = new Date("2026-05-12T00:00:00Z");
    const tNewer = new Date("2026-05-12T01:00:00Z");
    utimesSync(older, tOlder, tOlder);
    utimesSync(newer, tNewer, tNewer);

    const snap = await getBackupSnapshot(dir, { now: () => 1 });
    assert.equal(snap.fileCount, 2);
    assert.equal(snap.latestAt, tNewer.getTime());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("filesystemSnapshotFromStatfs reports total, used, free, and available bytes", () => {
  const snap = filesystemSnapshotFromStatfs(
    "/data",
    { bsize: 1024, blocks: 100, bfree: 25, bavail: 20 },
    42,
  );

  assert.deepEqual(snap, {
    path: "/data",
    totalBytes: 102_400,
    usedBytes: 81_920,
    freeBytes: 25_600,
    availableBytes: 20_480,
    usedFraction: 0.8,
    computedAt: 42,
  });
});

test("getFilesystemUsage caches results within TTL and dedupes inflight callers", async () => {
  _resetDiskUsageCachesForTests();
  let calls = 0;
  const reader = async () => {
    calls += 1;
    return { bsize: 1024, blocks: 10, bfree: 5, bavail: 4 };
  };
  const fixedNow = 50_000;
  const [a, b] = await Promise.all([
    getFilesystemUsage("/fs1", { now: () => fixedNow, reader }),
    getFilesystemUsage("/fs1", { now: () => fixedNow, reader }),
  ]);
  assert.equal(a.totalBytes, 10_240);
  assert.equal(b.availableBytes, 4096);
  assert.equal(calls, 1);

  const c = await getFilesystemUsage("/fs1", {
    now: () => fixedNow + 30_000,
    reader,
  });
  assert.equal(c.usedBytes, 6144);
  assert.equal(calls, 1);

  await getFilesystemUsage("/fs1", {
    now: () => fixedNow + 120_000,
    reader,
  });
  assert.equal(calls, 2);
});

// Regression: mtimeMs carries sub-millisecond precision, but the
// `system.diskUsage` RPC contract types `latestAt` as an integer. A
// fractional value fails the client's zod parse and blanks the whole disk
// read (the bug that made the Storage panel read "unavailable" after a
// backup landed).
test("defaultBackupLister floors latestAt to an integer epoch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "beacon-backups-int-"));
  try {
    const file = join(dir, "snap.tar.zst");
    writeFileSync(file, "x");
    // Sub-millisecond mtime: 1_700_000_000.1234567s → fractional ms.
    utimesSync(file, 1_700_000_000.1234567, 1_700_000_000.1234567);
    const out = await defaultBackupLister(dir);
    assert.equal(out.fileCount, 1);
    assert.ok(out.latestAt != null);
    assert.ok(
      Number.isInteger(out.latestAt),
      `latestAt should be an integer, got ${out.latestAt}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

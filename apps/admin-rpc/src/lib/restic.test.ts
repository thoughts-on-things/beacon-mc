import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Restic,
  type ResticRunner,
  type ResticRunResult,
  beaconIdFromTags,
  beaconSnapshotTag,
  buildBackupArgs,
  parseBackupSummary,
  parseSnapshots,
  parseStats,
  repoEnv,
} from "./restic.js";

const encRepo = { location: "/backups/repo", password: "s3cr3t", encrypted: true };
const plainRepo = { location: "/backups/repo", password: "", encrypted: false };

// A runner that records calls and replays canned results.
function fakeRunner(results: ResticRunResult[]): {
  run: ResticRunner;
  calls: { args: string[]; env: Record<string, string>; cwd?: string }[];
} {
  const calls: { args: string[]; env: Record<string, string>; cwd?: string }[] = [];
  let i = 0;
  const run: ResticRunner = async (args, opts) => {
    calls.push({ args, env: opts.env, cwd: opts.cwd });
    return results[i++] ?? { stdout: "", stderr: "", code: 0 };
  };
  return { run, calls };
}

const ok = (stdout = ""): ResticRunResult => ({ stdout, stderr: "", code: 0 });

test("repoEnv puts the secret in env, never on argv; omits password when unencrypted", () => {
  assert.equal(repoEnv(encRepo).RESTIC_PASSWORD, "s3cr3t");
  assert.equal(repoEnv(encRepo).RESTIC_REPOSITORY, "/backups/repo");
  assert.equal("RESTIC_PASSWORD" in repoEnv(plainRepo), false);
});

test("buildBackupArgs tags the snapshot and adds the no-password flag for plain repos", () => {
  const args = buildBackupArgs(plainRepo, {
    paths: ["/mc-data/world", "/mc-data/config"],
    tags: ["beacon", beaconSnapshotTag("snap_1")],
  });
  assert.deepEqual(args, [
    "backup",
    "--json",
    "--tag",
    "beacon",
    "--tag",
    "beacon-snap=snap_1",
    "--insecure-no-password",
    "/mc-data/world",
    "/mc-data/config",
  ]);
  // Encrypted repos omit the flag.
  assert.equal(
    buildBackupArgs(encRepo, { paths: ["/x"], tags: [] }).includes("--insecure-no-password"),
    false,
  );
});

test("buildBackupArgs emits an --exclude per pattern, between the tags and the paths", () => {
  const args = buildBackupArgs(plainRepo, {
    paths: ["/mc-data/world"],
    tags: ["beacon"],
    excludes: ["**/DistantHorizons.sqlite*", "**/session.lock"],
  });
  // Each pattern is preceded by its own --exclude flag.
  const i = args.indexOf("**/DistantHorizons.sqlite*");
  assert.equal(args[i - 1], "--exclude");
  assert.ok(args.includes("**/session.lock"));
  assert.equal(args.filter((a) => a === "--exclude").length, 2);
  // The path operand still comes last.
  assert.equal(args[args.length - 1], "/mc-data/world");
  // No excludes ⇒ no --exclude flag at all (unchanged behavior).
  assert.equal(
    buildBackupArgs(plainRepo, { paths: ["/x"], tags: [] }).includes("--exclude"),
    false,
  );
});

test("parseBackupSummary reads the trailing summary line past progress noise", () => {
  const stdout = [
    JSON.stringify({ message_type: "status", percent_done: 0.5 }),
    JSON.stringify({ message_type: "status", percent_done: 1 }),
    JSON.stringify({
      message_type: "summary",
      snapshot_id: "abc123",
      data_added: 1024,
      total_bytes_processed: 999999,
    }),
  ].join("\n");
  const summary = parseBackupSummary(stdout);
  assert.deepEqual(summary, {
    snapshotId: "abc123",
    dataAddedBytes: 1024,
    totalBytesProcessed: 999999,
  });
});

test("parseBackupSummary returns null when there is no summary", () => {
  assert.equal(parseBackupSummary('{"message_type":"status"}'), null);
  assert.equal(parseBackupSummary("not json"), null);
});

test("parseStats and parseSnapshots tolerate junk", () => {
  assert.deepEqual(parseStats('{"total_size":2048,"total_file_count":12}'), {
    totalSizeBytes: 2048,
    totalFileCount: 12,
  });
  assert.equal(parseStats("oops"), null);
  const snaps = parseSnapshots(
    JSON.stringify([{ id: "long", short_id: "shrt", time: "t", tags: ["beacon"] }]),
  );
  assert.equal(snaps[0]!.shortId, "shrt");
  assert.deepEqual(parseSnapshots("nope"), []);
});

test("beacon tag round-trips a snapshot id", () => {
  assert.equal(beaconIdFromTags(["beacon", beaconSnapshotTag("snap_9")]), "snap_9");
  assert.equal(beaconIdFromTags(["beacon"]), null);
});

test("init tolerates an already-initialized repo", async () => {
  const { run } = fakeRunner([
    { stdout: "", stderr: "Fatal: config already exists", code: 1 },
  ]);
  const result = await new Restic(run).init(encRepo);
  assert.equal(result, "existing");
});

test("init throws on a real failure", async () => {
  const { run } = fakeRunner([{ stdout: "", stderr: "Fatal: permission denied", code: 1 }]);
  await assert.rejects(() => new Restic(run).init(encRepo), /permission denied/);
});

test("canUnlock verifies repository credentials without touching pack data", async () => {
  const good = fakeRunner([ok("[]")]);
  assert.deepEqual(await new Restic(good.run).canUnlock(encRepo), {
    ok: true,
    detail: "repository unlocked",
  });
  assert.deepEqual(good.calls[0]!.args, ["snapshots", "--json"]);

  const bad = fakeRunner([
    {
      stdout: "",
      stderr: JSON.stringify({
        message_type: "exit_error",
        message: "wrong password or no key found",
      }),
      code: 12,
    },
  ]);
  const result = await new Restic(bad.run).canUnlock(encRepo);
  assert.equal(result.ok, false);
  assert.match(result.detail, /configured password doesn't unlock/);
});

test("backup keeps an exit-3 snapshot and names the files it lacks", async () => {
  const summaryLine = JSON.stringify({
    message_type: "summary",
    snapshot_id: "deadbeef",
    data_added: 50,
    total_bytes_processed: 100,
  });
  const stderr = [
    JSON.stringify({
      message_type: "error",
      error: { message: "open /mc-data/world/level.dat: permission denied" },
      during: "archival",
      item: "/mc-data/world/level.dat",
    }),
    "Warning: at least one source file could not be read",
  ].join("\n");
  const { run, calls } = fakeRunner([{ stdout: summaryLine, stderr, code: 3 }]);
  const res = await new Restic(run).backup(encRepo, {
    cwd: "/mc-data",
    paths: ["/mc-data/world"],
    tags: ["beacon"],
  });
  assert.equal(res.snapshotId, "deadbeef");
  assert.equal(res.dataAddedBytes, 50);
  assert.deepEqual(res.unreadable, ["/mc-data/world/level.dat"]);
  assert.equal(calls[0]!.cwd, "/mc-data");
});

test("forget is a no-op with no ids and passes --prune through", async () => {
  const empty = fakeRunner([]);
  await new Restic(empty.run).forget(encRepo, { snapshotIds: [], prune: true });
  assert.equal(empty.calls.length, 0, "no ids ⇒ no invocation");

  const some = fakeRunner([ok()]);
  await new Restic(some.run).forget(encRepo, { snapshotIds: ["a", "b"], prune: true });
  assert.deepEqual(some.calls[0]!.args, ["forget", "a", "b", "--prune"]);
});

test("copy threads the source repo + password as env and flags an unencrypted source", async () => {
  const { run, calls } = fakeRunner([ok()]);
  await new Restic(run).copy(plainRepo, encRepo, { snapshotId: "snap" });
  assert.equal(calls[0]!.env.RESTIC_FROM_REPOSITORY, "/backups/repo");
  assert.equal(calls[0]!.env.RESTIC_REPOSITORY, "/backups/repo");
  assert.ok(calls[0]!.args.includes("--from-insecure-no-password"));
});

test("check reports failure detail from stderr", async () => {
  const { run } = fakeRunner([{ stdout: "", stderr: "pack 1234 is damaged", code: 1 }]);
  const res = await new Restic(run).check(encRepo);
  assert.equal(res.ok, false);
  assert.match(res.detail, /damaged/);
});

test("version parses the restic version string", async () => {
  const { run } = fakeRunner([ok("restic 0.18.0 compiled with go1.23\n")]);
  const v = await new Restic(run).version();
  assert.deepEqual(v, { ok: true, version: "0.18.0" });
});

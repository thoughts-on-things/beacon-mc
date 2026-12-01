import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildReExecArgs,
  cliInstallDir,
  copyHostCliTree,
  hostCliUpdateStatusMessage,
  installedHostCliVersion,
  shouldSelfUpdate,
  updateHostCli,
} from "./self-update.js";

const base = {
  target: "0.23.0",
  interactive: true,
  isHelper: false,
  alreadyUpdated: false,
  currentVersion: "0.22.0",
  platform: "linux" as NodeJS.Platform,
};

test("self-updates on the interactive host path when the version differs", () => {
  assert.equal(shouldSelfUpdate(base), true);
});

test("no self-update when already at the target version", () => {
  assert.equal(shouldSelfUpdate({ ...base, currentVersion: "0.23.0" }), false);
  // A v-prefix mismatch is not a real difference.
  assert.equal(shouldSelfUpdate({ ...base, currentVersion: "v0.23.0" }), false);
});

test("the web helper, re-execs, and non-TTY never self-update", () => {
  assert.equal(shouldSelfUpdate({ ...base, isHelper: true }), false);
  assert.equal(shouldSelfUpdate({ ...base, alreadyUpdated: true }), false);
  assert.equal(shouldSelfUpdate({ ...base, interactive: false }), false);
});

test("self-update runs on Windows too (install.ps1), not just POSIX", () => {
  assert.equal(shouldSelfUpdate({ ...base, platform: "win32" }), true);
  // Still gated by the same release/version rules on Windows.
  assert.equal(shouldSelfUpdate({ ...base, platform: "win32", currentVersion: "0.0.0" }), false);
  assert.equal(shouldSelfUpdate({ ...base, platform: "win32", currentVersion: "0.23.0" }), false);
});

test("a source build (0.0.0) has no published tarball to install", () => {
  assert.equal(shouldSelfUpdate({ ...base, currentVersion: "0.0.0" }), false);
});

test("re-exec drops --dir so the new CLI re-fans across the whole fleet", () => {
  assert.deepEqual(buildReExecArgs("0.38.0"), ["upgrade", "0.38.0", "--yes"]);
});

test("re-exec keeps --dir when one beacon was over-specified", () => {
  assert.deepEqual(buildReExecArgs("0.38.0", "/srv/beacon"), [
    "upgrade",
    "0.38.0",
    "--yes",
    "--dir",
    "/srv/beacon",
  ]);
});

test("cliInstallDir points at the monorepo root", () => {
  assert.ok(existsSync(path.join(cliInstallDir(), "packages/cli/package.json")));
});

test("copyHostCliTree replaces contents and keeps files owner-writable", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "beacon-host-cli-copy-"));
  const source = path.join(dir, "source");
  const mount = path.join(dir, "mount");
  const owner = path.join(dir, "owner");
  try {
    mkdirSync(path.join(source, "packages", "cli", "dist"), { recursive: true });
    writeFileSync(
      path.join(source, "packages", "cli", "dist", "index.js"),
      "#!/usr/bin/env node\n",
    );
    writeFileSync(path.join(source, "package.json"), "{}\n");
    mkdirSync(mount, { recursive: true });
    writeFileSync(path.join(mount, "stale.txt"), "old\n");
    mkdirSync(owner, { recursive: true });

    copyHostCliTree({ sourcePath: source, mountPath: mount, ownerPath: owner });

    assert.equal(existsSync(path.join(mount, "stale.txt")), false);
    assert.equal(readFileSync(path.join(mount, "package.json"), "utf8"), "{}\n");
    const entry = path.join(mount, "packages", "cli", "dist", "index.js");
    assert.equal(readFileSync(entry, "utf8"), "#!/usr/bin/env node\n");
    assert.notEqual(statSync(entry).mode & 0o700, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host CLI update status messages surface stale-host recovery", () => {
  assert.equal(
    hostCliUpdateStatusMessage("0.41.0", "/srv/beacon", "updated"),
    "Upgraded to 0.41.0. Host CLI updated to 0.41.0.",
  );
  assert.match(
    hostCliUpdateStatusMessage("0.41.0", "/srv/beacon", "missing"),
    /beacon upgrade 0\.41\.0 --yes --dir \/srv\/beacon/,
  );
  assert.match(
    hostCliUpdateStatusMessage("0.41.0", "/srv/beacon", "failed"),
    /host CLI update failed/,
  );
});

test("updateHostCli is fast-forward only: never downgrades a shared host CLI", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "beacon-monotonic-"));
  try {
    const mount = path.join(dir, "mount");
    mkdirSync(path.join(mount, "packages", "cli"), { recursive: true });
    writeFileSync(
      path.join(mount, "packages", "cli", "package.json"),
      JSON.stringify({ name: "@beacon/cli", version: "0.42.0" }),
    );
    // Older AND equal targets are skipped (the install is already current);
    // the copy source (/app) doesn't even exist in this test, so reaching the
    // copy path would throw "failed" instead of skipping.
    assert.equal(updateHostCli(mount, "0.41.0"), "skipped");
    assert.equal(updateHostCli(mount, "v0.42.0"), "skipped");
    assert.equal(installedHostCliVersion(mount), "0.42.0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installedHostCliVersion reads null from a missing or corrupt install", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "beacon-monotonic-"));
  try {
    assert.equal(installedHostCliVersion(path.join(dir, "nope")), null);
    const mount = path.join(dir, "mount");
    mkdirSync(path.join(mount, "packages", "cli"), { recursive: true });
    writeFileSync(path.join(mount, "packages", "cli", "package.json"), "not json");
    assert.equal(installedHostCliVersion(mount), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

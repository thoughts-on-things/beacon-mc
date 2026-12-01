import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { startUpgradeReporter } from "./upgrade-status.js";

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test("reporter is a no-op when the status-file env is unset", () => {
  const prev = process.env.BEACON_UPGRADE_STATUS_FILE;
  delete process.env.BEACON_UPGRADE_STATUS_FILE;
  try {
    const reporter = startUpgradeReporter("0.21.0");
    assert.equal(reporter.active, false);
    // Must not throw.
    reporter.phase("pulling");
    reporter.finish("succeeded");
  } finally {
    restoreEnv("BEACON_UPGRADE_STATUS_FILE", prev);
  }
});

test("reporter writes the status contract through to a terminal state", () => {
  const dir = mkdtempSync(join(tmpdir(), "beacon-cli-upgrade-test-"));
  const path = join(dir, "upgrade-status.json");
  const prevFile = process.env.BEACON_UPGRADE_STATUS_FILE;
  const prevPrevious = process.env.BEACON_UPGRADE_PREVIOUS;
  const prevUser = process.env.BEACON_UPGRADE_USER;
  process.env.BEACON_UPGRADE_STATUS_FILE = path;
  process.env.BEACON_UPGRADE_PREVIOUS = "0.20.0";
  process.env.BEACON_UPGRADE_USER = "user-7";

  try {
    const reporter = startUpgradeReporter("0.21.0");
    assert.equal(reporter.active, true);

    // Initial write is "starting".
    let s = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(s.phase, "starting");
    assert.equal(s.target, "0.21.0");
    assert.equal(s.previous, "0.20.0");
    assert.equal(s.requestedByUserId, "user-7");
    assert.equal(s.done, false);
    assert.equal(s.ok, null);
    assert.equal(s.schema, 1);

    reporter.phase("recreating", "Recreating services…");
    s = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(s.phase, "recreating");
    assert.equal(s.message, "Recreating services…");
    assert.equal(typeof s.updatedAt, "number");

    reporter.finish("succeeded", { message: "Upgraded to 0.21.0." });
    s = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(s.phase, "succeeded");
    assert.equal(s.done, true);
    assert.equal(s.ok, true);
  } finally {
    restoreEnv("BEACON_UPGRADE_STATUS_FILE", prevFile);
    restoreEnv("BEACON_UPGRADE_PREVIOUS", prevPrevious);
    restoreEnv("BEACON_UPGRADE_USER", prevUser);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rolledback and failed are terminal non-ok states", () => {
  const dir = mkdtempSync(join(tmpdir(), "beacon-cli-upgrade-test-"));
  const path = join(dir, "upgrade-status.json");
  const prevFile = process.env.BEACON_UPGRADE_STATUS_FILE;
  process.env.BEACON_UPGRADE_STATUS_FILE = path;
  try {
    const reporter = startUpgradeReporter("0.21.0");
    reporter.finish("rolledback", { message: "Rolled back to 0.20.0." });
    const s = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(s.phase, "rolledback");
    assert.equal(s.done, true);
    assert.equal(s.ok, false);
  } finally {
    restoreEnv("BEACON_UPGRADE_STATUS_FILE", prevFile);
    rmSync(dir, { recursive: true, force: true });
  }
});

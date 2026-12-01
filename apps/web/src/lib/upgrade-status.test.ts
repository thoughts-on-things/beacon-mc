import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  UPGRADE_STALE_MS,
  type UpgradeStatus,
} from "@beacon/shared/upgrade-status";
import {
  pendingUpgradeStatus,
  readUpgradeStatusSnapshot,
} from "./upgrade-status";

function withTmp(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "beacon-web-upgrade-test-"));
  return {
    path: join(dir, "upgrade-status.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function statusWith(phase: UpgradeStatus["phase"]): UpgradeStatus {
  return {
    schema: 1,
    target: "0.33.0",
    previous: "0.32.0",
    phase,
    done: phase === "succeeded",
    ok: phase === "succeeded" ? true : null,
    message: null,
    error: null,
    startedAt: 1000,
    updatedAt: 2000,
    requestedByUserId: "user-1",
  };
}

test("pendingUpgradeStatus returns null for a finished (inactive) upgrade", () => {
  // The reported bug: a leftover succeeded status masked the "Update to X"
  // button forever. A non-active snapshot must not be forwarded to the panel.
  assert.equal(
    pendingUpgradeStatus({ active: false, status: statusWith("succeeded") }),
    null,
  );
});

test("pendingUpgradeStatus ignores a stale (inactive) non-terminal status", () => {
  assert.equal(
    pendingUpgradeStatus({ active: false, status: statusWith("waiting") }),
    null,
  );
});

test("pendingUpgradeStatus forwards an in-flight (active) upgrade", () => {
  const status = statusWith("waiting");
  assert.equal(pendingUpgradeStatus({ active: true, status }), status);
});

test("pendingUpgradeStatus handles a missing snapshot", () => {
  assert.equal(pendingUpgradeStatus(null), null);
});

test("readUpgradeStatusSnapshot returns inactive when no status file exists", () => {
  const { path, cleanup } = withTmp();
  try {
    assert.deepEqual(readUpgradeStatusSnapshot(1000, path), {
      active: false,
      status: null,
    });
  } finally {
    cleanup();
  }
});

test("readUpgradeStatusSnapshot exposes active status from the shared data volume", () => {
  const { path, cleanup } = withTmp();
  try {
    writeFileSync(
      path,
      JSON.stringify({
        schema: 1,
        target: "0.22.0",
        previous: "0.21.0",
        phase: "waiting",
        done: false,
        ok: null,
        message: "Waiting for the new stack to become healthy...",
        error: null,
        startedAt: 1000,
        updatedAt: 2000,
        requestedByUserId: "user-1",
      }),
    );

    const snapshot = readUpgradeStatusSnapshot(2000 + 10_000, path);
    assert.equal(snapshot.active, true);
    assert.equal(snapshot.status?.phase, "waiting");
    assert.equal(snapshot.status?.target, "0.22.0");

    assert.equal(
      readUpgradeStatusSnapshot(2000 + UPGRADE_STALE_MS + 1, path).active,
      false,
    );
  } finally {
    // The read keeps the test honest that the temp file actually existed.
    assert.doesNotThrow(() => readFileSync(path, "utf8"));
    cleanup();
  }
});

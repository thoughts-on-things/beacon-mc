import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isSmartSleepActive,
  observeSmartSleepPlayerCount,
  reconcileSmartSleepMarker,
  resetSmartSleepInference,
  stageSmartSleepPolicy,
  wakeSmartSleep,
} from "./smart-sleep.js";

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "beacon-smart-sleep-"));
}

test("coordinator parks fallback on native versions and un-parks legacy", () => {
  const dir = tempDir();
  try {
    assert.equal(
      reconcileSmartSleepMarker(
        { VERSION: "26.1.2", PAUSE_WHEN_EMPTY_SECONDS: "60" },
        dir,
      ),
      "native",
    );
    assert.match(readFileSync(path.join(dir, ".skip-pause"), "utf8"), /beacon/);
    assert.equal(
      reconcileSmartSleepMarker(
        { VERSION: "1.21.1", PAUSE_WHEN_EMPTY_SECONDS: "60" },
        dir,
      ),
      "legacy",
    );
    assert.throws(() => readFileSync(path.join(dir, ".skip-pause"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("coordinator preserves an operator-owned skip marker", () => {
  const dir = tempDir();
  try {
    const skip = path.join(dir, ".skip-pause");
    writeFileSync(skip, "operator override\n");
    reconcileSmartSleepMarker(
      { VERSION: "1.21.1", PAUSE_WHEN_EMPTY_SECONDS: "60" },
      dir,
    );
    assert.equal(readFileSync(skip, "utf8"), "operator override\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("coordinator clears a wake lease left behind by a crash", () => {
  const dir = tempDir();
  try {
    const skip = path.join(dir, ".skip-pause");
    writeFileSync(skip, "beacon: temporary wake lease\n");
    reconcileSmartSleepMarker(
      { VERSION: "1.21.1", PAUSE_WHEN_EMPTY_SECONDS: "60" },
      dir,
    );
    assert.throws(() => readFileSync(skip, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("zero disables both implementations", () => {
  const dir = tempDir();
  try {
    assert.equal(
      reconcileSmartSleepMarker(
        { VERSION: "1.21.1", PAUSE_WHEN_EMPTY_SECONDS: "0" },
        dir,
      ),
      "disabled",
    );
    assert.match(readFileSync(path.join(dir, ".skip-pause"), "utf8"), /beacon/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pending recreate policy wins over a stale live-env coordinator tick", () => {
  const dir = tempDir();
  try {
    stageSmartSleepPolicy(
      { VERSION: "26.1.2", PAUSE_WHEN_EMPTY_SECONDS: "60" },
      dir,
    );
    assert.match(readFileSync(path.join(dir, ".skip-pause"), "utf8"), /beacon/);

    // Docker inspect can still return the previous legacy container for one
    // cache window. It must not remove the pending native parking marker.
    assert.equal(
      reconcileSmartSleepMarker(
        { VERSION: "1.21.1", PAUSE_WHEN_EMPTY_SECONDS: "60" },
        dir,
      ),
      "native",
    );
    assert.match(readFileSync(path.join(dir, ".skip-pause"), "utf8"), /beacon/);

    // Once inspect sees the new container, the pending override retires.
    reconcileSmartSleepMarker(
      { VERSION: "26.1.2", PAUSE_WHEN_EMPTY_SECONDS: "60" },
      dir,
    );
    reconcileSmartSleepMarker(
      { VERSION: "1.21.1", PAUSE_WHEN_EMPTY_SECONDS: "60" },
      dir,
    );
    assert.throws(() => readFileSync(path.join(dir, ".skip-pause"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed recreate cancels its pending marker policy", () => {
  const dir = tempDir();
  try {
    const lease = stageSmartSleepPolicy(
      { VERSION: "26.1.2", PAUSE_WHEN_EMPTY_SECONDS: "60" },
      dir,
    );
    lease.cancel({ VERSION: "1.21.1", PAUSE_WHEN_EMPTY_SECONDS: "60" });
    assert.throws(() => readFileSync(path.join(dir, ".skip-pause"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native inference waits the full delay and resets when a player joins", () => {
  resetSmartSleepInference();
  const env = { VERSION: "26.1.2", PAUSE_WHEN_EMPTY_SECONDS: "60" };
  assert.equal(observeSmartSleepPlayerCount(env, 0, 1_000), false);
  assert.equal(observeSmartSleepPlayerCount(env, 0, 60_999), false);
  assert.equal(observeSmartSleepPlayerCount(env, 0, 61_000), true);
  assert.equal(isSmartSleepActive("/path/that/does/not/exist"), true);
  assert.equal(observeSmartSleepPlayerCount(env, 1, 61_001), false);
  assert.equal(isSmartSleepActive("/path/that/does/not/exist"), false);
});

test("concurrent RCON wakes share one lease and one network knock", async () => {
  const dir = tempDir();
  try {
    const paused = path.join(dir, ".paused");
    writeFileSync(paused, "paused\n");
    let knocks = 0;
    const knock = async () => {
      knocks += 1;
      await new Promise((resolve) => setImmediate(resolve));
      unlinkSync(paused);
    };
    const [first, second] = await Promise.all([
      wakeSmartSleep(dir, { knock }),
      wakeSmartSleep(dir, { knock }),
    ]);
    assert.equal(first, true);
    assert.equal(second, true);
    assert.equal(knocks, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a runtime without smart sleep (Pumpkin) is disabled and never inferred asleep", () => {
  const dir = tempDir();
  try {
    const env = { TYPE: "PUMPKIN", VERSION: "26.3", PAUSE_WHEN_EMPTY_SECONDS: "1" };
    assert.equal(reconcileSmartSleepMarker(env, dir), "disabled");
    resetSmartSleepInference();
    assert.equal(observeSmartSleepPlayerCount(env, 0, 0), false);
    assert.equal(observeSmartSleepPlayerCount(env, 0, 60_000), false);
  } finally {
    resetSmartSleepInference();
    rmSync(dir, { recursive: true, force: true });
  }
});

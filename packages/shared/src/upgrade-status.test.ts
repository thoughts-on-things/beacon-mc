import assert from "node:assert/strict";
import { test } from "node:test";

import {
  UPGRADE_STALE_MS,
  UPGRADE_STATUS_SCHEMA_VERSION,
  isTerminalPhase,
  isUpgradeActive,
  parseUpgradeStatus,
  type UpgradeStatus,
} from "./upgrade-status.js";

function status(over: Partial<UpgradeStatus> = {}): UpgradeStatus {
  return {
    schema: UPGRADE_STATUS_SCHEMA_VERSION,
    target: "0.21.0",
    previous: "0.20.0",
    phase: "waiting",
    done: false,
    ok: null,
    message: null,
    error: null,
    startedAt: 0,
    updatedAt: 0,
    requestedByUserId: null,
    ...over,
  };
}

test("terminal phases are recognised", () => {
  for (const p of ["succeeded", "rolledback", "failed"] as const) {
    assert.equal(isTerminalPhase(p), true);
  }
  for (const p of ["starting", "pulling", "recreating", "waiting", "rolling-back"] as const) {
    assert.equal(isTerminalPhase(p), false);
  }
});

test("active requires non-terminal AND fresh heartbeat", () => {
  assert.equal(isUpgradeActive(null, 0), false);
  // fresh
  assert.equal(isUpgradeActive(status({ updatedAt: 100 }), 100 + 1000), true);
  // stale
  assert.equal(
    isUpgradeActive(status({ updatedAt: 100 }), 100 + UPGRADE_STALE_MS + 1),
    false,
  );
  // terminal is never active
  assert.equal(
    isUpgradeActive(status({ phase: "succeeded", updatedAt: 100 }), 101),
    false,
  );
});

test("parseUpgradeStatus rejects malformed input", () => {
  assert.equal(parseUpgradeStatus("not json"), null);
  assert.equal(parseUpgradeStatus("null"), null);
  assert.equal(parseUpgradeStatus(JSON.stringify({ phase: "waiting" })), null);
  const ok = parseUpgradeStatus(JSON.stringify(status()));
  assert.equal(ok?.target, "0.21.0");
});

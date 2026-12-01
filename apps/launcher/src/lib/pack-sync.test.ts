import assert from "node:assert/strict";
import { test } from "node:test";

import { packSyncState } from "./pack-sync";

test("packSyncState is unknown without both hashes", () => {
  assert.equal(packSyncState(null, "h"), "unknown");
  assert.equal(packSyncState("h", null), "unknown");
  assert.equal(packSyncState(undefined, undefined), "unknown");
  assert.equal(packSyncState("", "h"), "unknown");
});

test("packSyncState compares the recorded install hash to the live one", () => {
  assert.equal(packSyncState("h1", "h1"), "in-sync");
  assert.equal(packSyncState("h1", "h2"), "update-available");
});

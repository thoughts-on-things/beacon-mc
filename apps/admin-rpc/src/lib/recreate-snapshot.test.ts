import assert from "node:assert/strict";
import { test } from "node:test";

import { changesMinecraftVersion } from "./recreate-snapshot.js";

test("upgrades, downgrades and unpinned versions count as a change", () => {
  assert.equal(changesMinecraftVersion("26.3", "26.4.1"), true);
  assert.equal(changesMinecraftVersion("26.3", "26.2"), true);
  assert.equal(changesMinecraftVersion("26.3", "LATEST"), true);
});

test("the same or an unknown version doesn't", () => {
  assert.equal(changesMinecraftVersion("26.3", "26.3"), false);
  assert.equal(changesMinecraftVersion("26.3", " 26.3 "), false);
  assert.equal(changesMinecraftVersion(undefined, "26.3"), false);
  assert.equal(changesMinecraftVersion("26.3", undefined), false);
});

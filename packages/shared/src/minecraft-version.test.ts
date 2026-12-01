import { test } from "node:test";
import assert from "node:assert/strict";

import {
  classifyMinecraftVersionChange,
  compareMinecraftReleaseVersions,
  parseMinecraftReleaseVersion,
} from "./minecraft-version.js";

test("parseMinecraftReleaseVersion accepts stable release strings", () => {
  assert.deepEqual(parseMinecraftReleaseVersion("1.21.11"), [1, 21, 11]);
  assert.deepEqual(parseMinecraftReleaseVersion("26.1.2"), [26, 1, 2]);
});

test("parseMinecraftReleaseVersion rejects aliases and snapshots", () => {
  assert.equal(parseMinecraftReleaseVersion("LATEST"), null);
  assert.equal(parseMinecraftReleaseVersion("25w31a"), null);
  assert.equal(parseMinecraftReleaseVersion("1.21.11-rc1"), null);
});

test("compareMinecraftReleaseVersions handles old and new MC schemes", () => {
  assert.equal(compareMinecraftReleaseVersions("1.21.11", "1.21.4"), 1);
  assert.equal(compareMinecraftReleaseVersions("1.21.4", "1.21.11"), -1);
  assert.equal(compareMinecraftReleaseVersions("26.1.2", "1.21.11"), 1);
  assert.equal(compareMinecraftReleaseVersions("26.1", "26.1.0"), 0);
});

test("classifyMinecraftVersionChange identifies downgrade preflights", () => {
  assert.deepEqual(classifyMinecraftVersionChange("26.1.2", "1.21.11"), {
    kind: "downgrade",
    current: "26.1.2",
    target: "1.21.11",
  });
  assert.deepEqual(classifyMinecraftVersionChange("1.21.11", "26.1.2"), {
    kind: "upgrade",
    current: "1.21.11",
    target: "26.1.2",
  });
  assert.equal(
    classifyMinecraftVersionChange("LATEST", "1.21.11").kind,
    "unknown",
  );
});

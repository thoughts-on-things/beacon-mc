import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ALL_REGENERABLE_CACHE_PATTERNS,
  DEFAULT_BACKUP_CAPTURE_CONFIG,
  PROTECTED_SAVE_SENTINELS,
  REGENERABLE_CACHE_RULES,
  effectiveExcludePatterns,
  excludeIsDangerous,
  excludeMatchesPath,
  safeExcludePatterns,
} from "./backup-capture-service.js";

test("the catalog ships Distant Horizons + the session lock, default-on", () => {
  const ids = REGENERABLE_CACHE_RULES.map((r) => r.id);
  assert.ok(ids.includes("distant-horizons"));
  assert.ok(ids.includes("session-lock"));
  assert.equal(DEFAULT_BACKUP_CAPTURE_CONFIG.skipRegenerableCaches, true);
});

test("effectiveExcludePatterns reflects the toggle", () => {
  assert.deepEqual(effectiveExcludePatterns({ skipRegenerableCaches: true }), [
    ...ALL_REGENERABLE_CACHE_PATTERNS,
  ]);
  assert.deepEqual(
    effectiveExcludePatterns({ skipRegenerableCaches: false }),
    [],
  );
});

test("the Distant Horizons glob matches its db across dimensions, layouts, and WAL sidecars", () => {
  const dh = "**/DistantHorizons.sqlite*";
  for (const p of [
    "world/data/DistantHorizons.sqlite", // overworld, vanilla/Fabric layout
    "world/data/DistantHorizons.sqlite-wal", // WAL sidecar (DH 2.1.0+)
    "world/data/DistantHorizons.sqlite-shm",
    "world/DIM-1/data/DistantHorizons.sqlite", // nether, in-folder dims
    "world/DIM1/data/DistantHorizons.sqlite", // end
    "world/dimensions/minecraft/the_nether/data/DistantHorizons.sqlite", // 26.1+
    "world_nether/DIM-1/data/DistantHorizons.sqlite", // Paper sibling
    "/mc-data/world/data/DistantHorizons.sqlite", // absolute (restic) form
  ]) {
    assert.ok(excludeMatchesPath(dh, p), `should match ${p}`);
  }
});

test("the Distant Horizons glob leaves the vanilla data/ files it sits beside untouched", () => {
  const dh = "**/DistantHorizons.sqlite*";
  for (const p of [
    "world/data/scoreboard.dat",
    "world/data/raids.dat",
    "world/data/map_0.dat",
    "world/data/minecraft/maps/1.dat",
    "world/data/command_storage_minecraft.dat",
  ]) {
    assert.equal(excludeMatchesPath(dh, p), false, `must not match ${p}`);
  }
});

// The load-bearing guarantee: a curated pattern can never match real save data.
test("SAFETY — no catalog pattern matches any protected save path", () => {
  for (const pattern of ALL_REGENERABLE_CACHE_PATTERNS) {
    assert.equal(
      excludeIsDangerous(pattern),
      false,
      `catalog pattern ${pattern} matches a protected save path`,
    );
  }
});

test("the guard flags the folder-shaped globs the anchoring exists to prevent", () => {
  for (const danger of [
    "**/data/**", // would eat scoreboards/maps/raids — the DH-folder trap
    "**/data",
    "world/data/",
    "**/region/**",
    "**/*.mca",
    "**/*.dat",
    "**/playerdata/**",
    "world/level.dat",
  ]) {
    assert.equal(excludeIsDangerous(danger), true, `${danger} must be flagged`);
  }
  // safeExcludePatterns keeps the safe glob and drops the dangerous one.
  assert.deepEqual(
    safeExcludePatterns(["**/data/**", "**/DistantHorizons.sqlite*"]),
    ["**/DistantHorizons.sqlite*"],
  );
});

test("the protected sentinels are reachable by the matcher (SAFETY isn't vacuous)", () => {
  // A pattern equal to a sentinel path must flag as dangerous — proving the
  // sentinel set is actually exercised by the matcher the SAFETY test relies on.
  for (const sentinel of PROTECTED_SAVE_SENTINELS) {
    assert.equal(
      excludeIsDangerous(sentinel),
      true,
      `sentinel ${sentinel} should match itself`,
    );
  }
});

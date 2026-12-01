import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  detectForbiddenSymlinkFromLog,
  sanitizeWorldSymlinks,
  worldScanRoots,
} from "./world-symlinks.js";

function tmpDataDir(): string {
  return mkdtempSync(join(tmpdir(), "world-symlinks-"));
}

// Build a modern (26.1+) world root with the overworld region living under
// dimensions/, returning the world root path.
function makeModernWorld(dataDir: string, name: string): string {
  const root = join(dataDir, name);
  const overworldRegion = join(root, "dimensions", "minecraft", "overworld", "region");
  mkdirSync(overworldRegion, { recursive: true });
  writeFileSync(join(root, "level.dat"), "x");
  writeFileSync(join(overworldRegion, "r.0.0.mca"), "chunkdata");
  return root;
}

test("drops a legacy `region` bridge alias, leaving the real data intact", async () => {
  const dataDir = tmpDataDir();
  try {
    const root = makeModernWorld(dataDir, "friends");
    // The exact failing shape: <world>/region -> dimensions/minecraft/overworld/region
    symlinkSync("dimensions/minecraft/overworld/region", join(root, "region"));

    const report = await sanitizeWorldSymlinks(worldScanRoots(dataDir, "friends"));

    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0]?.action, "dropped-alias");
    // The alias is gone…
    assert.equal(existsSync(join(root, "region")), false);
    // …and the canonical data Minecraft reads is untouched.
    assert.equal(
      readFileSync(
        join(root, "dimensions", "minecraft", "overworld", "region", "r.0.0.mca"),
        "utf8",
      ),
      "chunkdata",
    );
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("materialises a reverse bridge: a symlink AT the canonical path is replaced by its real target", async () => {
  const dataDir = tmpDataDir();
  try {
    const root = join(dataDir, "w");
    // Modern layout (dimensions/ exists) but the overworld region is a symlink
    // pointing back at a legacy top-level region dir that holds the bytes.
    mkdirSync(join(root, "dimensions", "minecraft", "overworld"), { recursive: true });
    const legacyRegion = join(root, "region");
    mkdirSync(legacyRegion, { recursive: true });
    writeFileSync(join(root, "level.dat"), "x");
    writeFileSync(join(legacyRegion, "r.0.0.mca"), "legacybytes");
    symlinkSync(
      "../../../region",
      join(root, "dimensions", "minecraft", "overworld", "region"),
    );

    const report = await sanitizeWorldSymlinks(worldScanRoots(dataDir, "w"));

    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0]?.action, "materialized");
    const canonical = join(root, "dimensions", "minecraft", "overworld", "region");
    // The canonical path is now a real directory holding the data…
    assert.equal(lstatSync(canonical).isSymbolicLink(), false);
    assert.equal(lstatSync(canonical).isDirectory(), true);
    assert.equal(readFileSync(join(canonical, "r.0.0.mca"), "utf8"), "legacybytes");
    // …and the legacy source was moved (no longer present).
    assert.equal(existsSync(legacyRegion), false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("materialises a symlinked datapack (MC reads the link path) instead of orphaning it", async () => {
  const dataDir = tmpDataDir();
  try {
    const root = makeModernWorld(dataDir, "w");
    // A non-canonical target: MC loads the datapack from <world>/datapacks/foo,
    // so the real files at packs/foo must end up there, not be dropped.
    mkdirSync(join(root, "packs", "foo"), { recursive: true });
    writeFileSync(join(root, "packs", "foo", "pack.mcmeta"), "{}");
    mkdirSync(join(root, "datapacks"), { recursive: true });
    symlinkSync("../packs/foo", join(root, "datapacks", "foo"));

    const report = await sanitizeWorldSymlinks(worldScanRoots(dataDir, "w"));

    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0]?.action, "materialized");
    const linkPath = join(root, "datapacks", "foo");
    assert.equal(lstatSync(linkPath).isSymbolicLink(), false);
    assert.equal(readFileSync(join(linkPath, "pack.mcmeta"), "utf8"), "{}");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("removes a symlink that escapes the world directory", async () => {
  const dataDir = tmpDataDir();
  try {
    const root = makeModernWorld(dataDir, "w");
    const outside = join(dataDir, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret"), "nope");
    symlinkSync(outside, join(root, "escape"));

    const report = await sanitizeWorldSymlinks(worldScanRoots(dataDir, "w"));

    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0]?.action, "removed-foreign");
    assert.equal(existsSync(join(root, "escape")), false);
    // The link target outside the world is never touched.
    assert.equal(existsSync(join(outside, "secret")), true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("removes a broken (dangling) symlink", async () => {
  const dataDir = tmpDataDir();
  try {
    const root = makeModernWorld(dataDir, "w");
    symlinkSync("does/not/exist", join(root, "region"));

    const report = await sanitizeWorldSymlinks(worldScanRoots(dataDir, "w"));

    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0]?.action, "removed-broken");
    assert.equal(existsSync(join(root, "region")), false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a clean world is a no-op (empty report)", async () => {
  const dataDir = tmpDataDir();
  try {
    makeModernWorld(dataDir, "w");
    const report = await sanitizeWorldSymlinks(worldScanRoots(dataDir, "w"));
    assert.equal(report.entries.length, 0);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("finds and drops a symlink nested deep in the tree", async () => {
  const dataDir = tmpDataDir();
  try {
    const root = makeModernWorld(dataDir, "w");
    const deep = join(root, "dimensions", "minecraft", "the_nether");
    mkdirSync(join(deep, "region"), { recursive: true });
    writeFileSync(join(deep, "region", "r.0.0.mca"), "nether");
    // A redundant alias deep in the tree: nether/poi -> nether/region
    symlinkSync("region", join(deep, "poi"));

    const report = await sanitizeWorldSymlinks(worldScanRoots(dataDir, "w"));

    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0]?.action, "dropped-alias");
    assert.equal(existsSync(join(deep, "poi")), false);
    assert.equal(existsSync(join(deep, "region")), true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("worldScanRoots includes legacy nether/end siblings when present", () => {
  const dataDir = tmpDataDir();
  try {
    mkdirSync(join(dataDir, "w"), { recursive: true });
    mkdirSync(join(dataDir, "w_nether"), { recursive: true });
    // no w_the_end
    const roots = worldScanRoots(dataDir, "w");
    assert.deepEqual(roots, [join(dataDir, "w"), join(dataDir, "w_nether")]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("detectForbiddenSymlinkFromLog parses the Paper validation error", () => {
  const tail = [
    "[19:46:01 ERROR]: Failed to start the minecraft server",
    "net.minecraft.world.level.validation.ContentValidationException: Failed to validate './friends'. Found forbidden symlinks: ./friends/region->dimensions/minecraft/overworld/region",
    "\tat net.minecraft.server.Main.main(Main.java:189) ~[paper-26.2.jar:26.2-34-2960379]",
  ].join("\n");
  const got = detectForbiddenSymlinkFromLog(tail);
  assert.ok(got);
  assert.deepEqual(got.entries, [
    "./friends/region->dimensions/minecraft/overworld/region",
  ]);
});

test("detectForbiddenSymlinkFromLog returns null for an unrelated boot failure", () => {
  const tail = [
    "[19:46:01 ERROR]: Failed to start the minecraft server",
    "java.lang.UnsupportedClassVersionError: class file version 69.0",
  ].join("\n");
  assert.equal(detectForbiddenSymlinkFromLog(tail), null);
});

test("detectForbiddenSymlinkFromLog tolerates the exception without the exact phrase", () => {
  const tail =
    "Caused by: ...ContentValidationException... a symlink was found and rejected";
  const got = detectForbiddenSymlinkFromLog(tail);
  assert.ok(got);
  assert.deepEqual(got.entries, []);
});

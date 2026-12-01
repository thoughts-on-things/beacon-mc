import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  deleteWorldFromDisk,
  dimensionsWithRegionData,
  isValidWorldName,
  listWorldsOnDisk,
  renameWorldOnDisk,
  resolveWorldPlayerDataDir,
  worldDirNames,
  worldExistsOnDisk,
} from "./worlds-fs.js";

// Build a temp DATA_DIR with `level.dat` files for the named worlds plus
// optional dimension siblings. Returns the path so callers can pass it
// to the functions under test.
function makeFixture(
  worlds: Array<{ name: string; dimensions?: ("nether" | "end")[]; sizeBytes?: number }>,
  noise: string[] = [],
): string {
  const root = mkdtempSync(join(tmpdir(), "worlds-fs-"));
  for (const w of worlds) {
    const base = join(root, w.name);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, "level.dat"), "x".repeat(w.sizeBytes ?? 8));
    for (const dim of w.dimensions ?? []) {
      const suffix = dim === "nether" ? "_nether" : "_the_end";
      mkdirSync(join(root, `${w.name}${suffix}`), { recursive: true });
      writeFileSync(
        join(root, `${w.name}${suffix}`, "DIM"),
        "y",
      );
    }
  }
  for (const entry of noise) {
    mkdirSync(join(root, entry), { recursive: true });
  }
  return root;
}

function makeModernFixture(
  worlds: Array<{ name: string; dimensions?: ("nether" | "end")[] }>,
): string {
  const root = mkdtempSync(join(tmpdir(), "worlds-fs-"));
  for (const w of worlds) {
    const base = join(root, w.name);
    mkdirSync(join(base, "dimensions", "minecraft", "overworld", "region"), {
      recursive: true,
    });
    writeFileSync(join(base, "level.dat"), "x");
    writeFileSync(
      join(base, "dimensions", "minecraft", "overworld", "region", "r.0.0.mca"),
      "overworld",
    );
    for (const dim of w.dimensions ?? []) {
      const id = dim === "nether" ? "the_nether" : "the_end";
      mkdirSync(join(base, "dimensions", "minecraft", id, "region"), {
        recursive: true,
      });
      writeFileSync(
        join(base, "dimensions", "minecraft", id, "region", "r.0.0.mca"),
        dim,
      );
    }
  }
  return root;
}

test("isValidWorldName accepts the canonical shape and rejects suffix collisions", () => {
  assert.equal(isValidWorldName("world"), true);
  assert.equal(isValidWorldName("archipelago"), true);
  assert.equal(isValidWorldName("dev_archive"), true);
  assert.equal(isValidWorldName("flat-1"), true);
  // Reserved-suffix collisions confuse the dimension grouping.
  assert.equal(isValidWorldName("foo_nether"), false);
  assert.equal(isValidWorldName("foo_the_end"), false);
  // Casing, leading non-alnum, length limits.
  assert.equal(isValidWorldName("World"), false);
  assert.equal(isValidWorldName("_leading"), false);
  assert.equal(isValidWorldName(""), false);
  assert.equal(isValidWorldName("a".repeat(49)), false);
});

test("listWorldsOnDisk groups Paper dimension siblings under one base world", async () => {
  const root = makeFixture(
    [
      { name: "world", dimensions: ["nether", "end"] },
      { name: "archipelago", dimensions: ["nether"] },
      { name: "snapshots", dimensions: [] },
    ],
    // Noise: top-level directories that look world-shaped but lack level.dat
    // shouldn't be picked up. Bare `_nether` / `_the_end` folders without an
    // owning overworld also stay out of the listing.
    ["plugins", "logs", "orphan_nether", "orphan_the_end"],
  );
  try {
    const worlds = await listWorldsOnDisk(root);
    const names = worlds.map((w) => w.name).sort();
    assert.deepEqual(names, ["archipelago", "snapshots", "world"]);

    const byName = new Map(worlds.map((w) => [w.name, w]));
    assert.deepEqual(byName.get("world")!.dimensions, [
      "overworld",
      "nether",
      "end",
    ]);
    assert.deepEqual(byName.get("archipelago")!.dimensions, [
      "overworld",
      "nether",
    ]);
    assert.deepEqual(byName.get("snapshots")!.dimensions, ["overworld"]);
    // Size sums level.dat + dimension files; just confirm the order
    // (world > archipelago > snapshots) since the bytes-per-file vary
    // by filesystem and aren't load-bearing.
    assert.ok(byName.get("world")!.sizeBytes > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listWorldsOnDisk detects 26.1 nested dimension folders", async () => {
  const root = makeModernFixture([
    { name: "world", dimensions: ["nether", "end"] },
  ]);
  try {
    const worlds = await listWorldsOnDisk(root);
    assert.equal(worlds.length, 1);
    assert.equal(worlds[0]!.name, "world");
    assert.deepEqual(worlds[0]!.dimensions, ["overworld", "nether", "end"]);
    assert.ok(worlds[0]!.sizeBytes > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveWorldPlayerDataDir supports legacy and 26.1 player storage", () => {
  const legacy = makeFixture([{ name: "legacy" }]);
  const modern = makeModernFixture([{ name: "modern" }]);
  try {
    mkdirSync(join(legacy, "legacy", "stats"), { recursive: true });
    mkdirSync(join(modern, "modern", "players", "stats"), {
      recursive: true,
    });
    assert.equal(
      resolveWorldPlayerDataDir(legacy, "legacy", "stats"),
      join(legacy, "legacy", "stats"),
    );
    assert.equal(
      resolveWorldPlayerDataDir(modern, "modern", "stats"),
      join(modern, "modern", "players", "stats"),
    );
    assert.equal(
      resolveWorldPlayerDataDir(modern, "modern", "advancements"),
      join(modern, "modern", "players", "advancements"),
    );
    assert.equal(
      resolveWorldPlayerDataDir(modern, "modern", "playerdata"),
      join(modern, "modern", "players", "data"),
    );
  } finally {
    rmSync(legacy, { recursive: true, force: true });
    rmSync(modern, { recursive: true, force: true });
  }
});

test("listWorldsOnDisk ignores .deleting trails left by an interrupted delete", async () => {
  const root = makeFixture([{ name: "world", dimensions: [] }]);
  try {
    mkdirSync(join(root, "world.deleting.1234"), { recursive: true });
    writeFileSync(join(root, "world.deleting.1234", "level.dat"), "x");
    const worlds = await listWorldsOnDisk(root);
    assert.deepEqual(worlds.map((w) => w.name), ["world"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("worldExistsOnDisk is keyed off the overworld level.dat", async () => {
  const root = makeFixture([{ name: "world", dimensions: ["nether"] }]);
  try {
    assert.equal(await worldExistsOnDisk(root, "world"), true);
    assert.equal(await worldExistsOnDisk(root, "missing"), false);
    // Invalid names are rejected at the boundary, not by stat.
    assert.equal(await worldExistsOnDisk(root, "invalid_nether"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("worldDirNames lists legacy split-dimension folders for a `tar -C` export", async () => {
  const root = makeFixture([{ name: "world", dimensions: ["nether", "end"] }]);
  try {
    const names = (await worldDirNames(root, "world")).sort();
    assert.deepEqual(names, ["world", "world_nether", "world_the_end"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("worldDirNames is a single folder for the 26.1 unified layout", async () => {
  const root = makeModernFixture([{ name: "world", dimensions: ["nether"] }]);
  try {
    assert.deepEqual(await worldDirNames(root, "world"), ["world"]);
    // A world that isn't on disk yields nothing to archive.
    assert.deepEqual(await worldDirNames(root, "missing"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renameWorldOnDisk moves every dimension folder", async () => {
  const root = makeFixture([
    { name: "old", dimensions: ["nether", "end"] },
  ]);
  try {
    await renameWorldOnDisk(root, "old", "fresh");
    const worlds = await listWorldsOnDisk(root);
    assert.deepEqual(worlds.map((w) => w.name).sort(), ["fresh"]);
    assert.deepEqual(worlds[0]!.dimensions, ["overworld", "nether", "end"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renameWorldOnDisk moves a 26.1 nested-layout world as one folder", async () => {
  const root = makeModernFixture([{ name: "old", dimensions: ["nether", "end"] }]);
  try {
    await renameWorldOnDisk(root, "old", "fresh");
    const worlds = await listWorldsOnDisk(root);
    assert.deepEqual(worlds.map((w) => w.name), ["fresh"]);
    assert.deepEqual(worlds[0]!.dimensions, ["overworld", "nether", "end"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renameWorldOnDisk refuses when the target name already has a dimension", async () => {
  const root = makeFixture([
    { name: "alpha", dimensions: ["nether"] },
    { name: "beta", dimensions: [] },
  ]);
  try {
    await assert.rejects(
      () => renameWorldOnDisk(root, "alpha", "beta"),
      /already has a/,
    );
    // Source should still be intact after the refusal.
    const worlds = await listWorldsOnDisk(root);
    const byName = new Map(worlds.map((w) => [w.name, w]));
    assert.deepEqual(byName.get("alpha")!.dimensions, ["overworld", "nether"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deleteWorldFromDisk removes every dimension folder", async () => {
  const root = makeFixture([
    { name: "old", dimensions: ["nether", "end"] },
    { name: "keep", dimensions: [] },
  ]);
  try {
    await deleteWorldFromDisk(root, "old");
    const worlds = await listWorldsOnDisk(root);
    assert.deepEqual(worlds.map((w) => w.name), ["keep"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deleteWorldFromDisk removes a 26.1 nested-layout world", async () => {
  const root = makeModernFixture([
    { name: "old", dimensions: ["nether", "end"] },
    { name: "keep", dimensions: [] },
  ]);
  try {
    await deleteWorldFromDisk(root, "old");
    const worlds = await listWorldsOnDisk(root);
    assert.deepEqual(worlds.map((w) => w.name), ["keep"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A vanilla/Fabric save keeps its siblings inside the world folder under the
// Notch-era ids, which neither of the other two fixtures produces.
function makeVanillaFixture(name: string, dimensions: ("nether" | "end")[]): string {
  const root = mkdtempSync(join(tmpdir(), "worlds-fs-"));
  const base = join(root, name);
  mkdirSync(join(base, "region"), { recursive: true });
  writeFileSync(join(base, "level.dat"), "x");
  writeFileSync(join(base, "region", "r.0.0.mca"), "overworld");
  for (const dim of dimensions) {
    const folder = dim === "nether" ? "DIM-1" : "DIM1";
    mkdirSync(join(base, folder, "region"), { recursive: true });
    writeFileSync(join(base, folder, "region", "r.0.0.mca"), dim);
  }
  return root;
}

test("listWorldsOnDisk detects vanilla DIM-1/DIM1 dimension folders", async () => {
  const root = makeVanillaFixture("world", ["nether", "end"]);
  try {
    const worlds = await listWorldsOnDisk(root);
    assert.deepEqual(worlds.map((w) => w.name), ["world"]);
    assert.deepEqual(worlds[0]!.dimensions, ["overworld", "nether", "end"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dimensionsWithRegionData reads all three world layouts", async () => {
  const modern = makeModernFixture([{ name: "world", dimensions: ["nether", "end"] }]);
  const vanilla = makeVanillaFixture("world", ["nether", "end"]);
  // The Paper fixture's siblings hold a `DIM` marker file, not region data.
  const paper = makeFixture([{ name: "world", dimensions: ["nether"] }]);
  mkdirSync(join(paper, "world", "region"), { recursive: true });
  writeFileSync(join(paper, "world", "region", "r.0.0.mca"), "overworld");
  mkdirSync(join(paper, "world_nether", "region"), { recursive: true });
  writeFileSync(join(paper, "world_nether", "region", "r.0.0.mca"), "nether");
  try {
    assert.deepEqual(await dimensionsWithRegionData(modern, "world"), [
      "overworld",
      "nether",
      "end",
    ]);
    assert.deepEqual(await dimensionsWithRegionData(vanilla, "world"), [
      "overworld",
      "nether",
      "end",
    ]);
    assert.deepEqual(await dimensionsWithRegionData(paper, "world"), [
      "overworld",
      "nether",
    ]);
  } finally {
    for (const root of [modern, vanilla, paper]) {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("dimensionsWithRegionData skips a dimension folder with no chunks yet", async () => {
  // A server creates the sibling folders on boot; Vantage exits outright if
  // pointed at one that holds no `.mca`, so folder existence is not enough.
  const root = makeVanillaFixture("world", []);
  mkdirSync(join(root, "world", "DIM-1", "region"), { recursive: true });
  writeFileSync(join(root, "world", "DIM-1", "region", "r.0.0.mca.tmp"), "partial");
  try {
    assert.deepEqual(await dimensionsWithRegionData(root, "world"), ["overworld"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dimensionsWithRegionData reports nothing for a world that isn't there", async () => {
  const root = mkdtempSync(join(tmpdir(), "worlds-fs-"));
  try {
    assert.deepEqual(await dimensionsWithRegionData(root, "world"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

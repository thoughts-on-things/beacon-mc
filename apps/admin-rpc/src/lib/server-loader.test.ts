import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_LOADER_ID,
  getLoaderById,
  getLoaderByType,
  isKnownLoaderType,
  javaExtensionBlocker,
  LOADER_VERSION_ENV_KEYS,
  loaderForVersionEnvKey,
  loaderRuntime,
  loaderSupports,
  loaderSwitchEnv,
  loaderSwitchNeedsWorldMigration,
  resolveActiveLoader,
  SERVER_LOADERS,
  worldStorageFamily,
} from "@beacon/shared/server-loader";

test("registry exposes the supported loaders", () => {
  assert.deepEqual(
    SERVER_LOADERS.map((l) => l.id).sort(),
    [
      "fabric",
      "folia",
      "forge",
      "neoforge",
      "paper",
      "pumpkin",
      "purpur",
      "quilt",
      "vanilla",
    ],
  );
});

test("registry invariants hold per loader kind", () => {
  for (const loader of SERVER_LOADERS) {
    if (loader.kind === "mod") {
      assert.equal(loader.installDir, "mods", `${loader.id} installDir`);
      assert.ok(loader.versionEnvKey, `${loader.id} needs a version env key`);
      assert.ok(loader.facets.length > 0, `${loader.id} facets`);
    } else if (loader.kind === "plugin") {
      assert.equal(loader.installDir, "plugins", `${loader.id} installDir`);
      assert.equal(loader.versionEnvKey, null, `${loader.id} version key`);
      assert.ok(loader.facets.length > 0, `${loader.id} facets`);
    } else if (loader.kind === "native") {
      assert.notEqual(loader.runtime, "itzg", `${loader.id} runtime`);
      assert.equal(loader.versionEnvKey, null, `${loader.id} version key`);
      assert.deepEqual(loader.facets, [], `${loader.id} facets`);
    } else {
      assert.equal(loader.installDir, null, `${loader.id} installDir`);
      assert.equal(loader.versionEnvKey, null, `${loader.id} version key`);
      assert.deepEqual(loader.facets, [], `${loader.id} facets`);
    }
  }
});

test("getLoaderByType resolves itzg TYPE values case-insensitively", () => {
  assert.equal(getLoaderByType("PAPER")?.id, "paper");
  assert.equal(getLoaderByType("paper")?.id, "paper");
  assert.equal(getLoaderByType("  NeoForge  ")?.id, "neoforge");
  assert.equal(getLoaderByType("not-a-loader"), undefined);
});

test("isKnownLoaderType gates real loaders only", () => {
  assert.equal(isKnownLoaderType("FABRIC"), true);
  assert.equal(isKnownLoaderType("fabric"), true);
  assert.equal(isKnownLoaderType("SPIGOT"), false);
  assert.equal(isKnownLoaderType(""), false);
});

test("LOADER_VERSION_ENV_KEYS covers exactly the mod-loader version keys", () => {
  assert.deepEqual(
    [...LOADER_VERSION_ENV_KEYS].sort(),
    [
      "FABRIC_LOADER_VERSION",
      "FORGE_VERSION",
      "NEOFORGE_VERSION",
      "QUILT_LOADER_VERSION",
    ],
  );
});

test("loaderForVersionEnvKey maps a version key back to its loader", () => {
  assert.equal(loaderForVersionEnvKey("FORGE_VERSION")?.id, "forge");
  assert.equal(loaderForVersionEnvKey("FABRIC_LOADER_VERSION")?.id, "fabric");
  assert.equal(loaderForVersionEnvKey("VERSION"), undefined);
});

test("resolveActiveLoader reads TYPE from a container env map", () => {
  assert.equal(resolveActiveLoader({ TYPE: "FABRIC" }).id, "fabric");
  assert.equal(resolveActiveLoader({ TYPE: "purpur" }).id, "purpur");
});

test("resolveActiveLoader falls back to the default when TYPE is absent or unknown", () => {
  assert.equal(resolveActiveLoader({}).id, DEFAULT_LOADER_ID);
  assert.equal(resolveActiveLoader({ TYPE: "" }).id, DEFAULT_LOADER_ID);
  assert.equal(resolveActiveLoader({ TYPE: "weird" }).id, DEFAULT_LOADER_ID);
});

test("the default loader id resolves to a real registry entry", () => {
  assert.ok(getLoaderById(DEFAULT_LOADER_ID));
});

test("loaderSwitchEnv clears mods and every version key for a fresh start", () => {
  const env = loaderSwitchEnv(getLoaderById("fabric")!);
  assert.equal(env.TYPE, "FABRIC");
  // No Vantage seed: the embedded CLI in admin-rpc owns the live map,
  // and any extra mods are added by the operator after the switch.
  assert.equal(env.MODRINTH_PROJECTS, "");
  // The previous loader's jars are wiped by the global REMOVE_OLD_MODS invariant
  // (ENFORCED_ENV), not by the switch patch — so it's no longer set here.
  assert.equal("REMOVE_OLD_MODS" in env, false);
  for (const key of LOADER_VERSION_ENV_KEYS) {
    assert.equal(env[key], "", `${key} cleared`);
  }
});

test("loaderSwitchEnv to vanilla also clears mods", () => {
  const env = loaderSwitchEnv(getLoaderById("vanilla")!);
  assert.equal(env.TYPE, "VANILLA");
  assert.equal(env.MODRINTH_PROJECTS, "");
  assert.equal("REMOVE_OLD_MODS" in env, false);
});

test("worldStorageFamily splits the Bukkit family from the vanilla family", () => {
  for (const id of ["paper", "purpur", "folia"] as const) {
    assert.equal(worldStorageFamily(getLoaderById(id)!), "bukkit", id);
  }
  for (const id of ["vanilla", "fabric", "quilt", "forge", "neoforge"] as const) {
    assert.equal(worldStorageFamily(getLoaderById(id)!), "vanilla", id);
  }
});

test("loaderSwitchNeedsWorldMigration flags only the Bukkit → vanilla direction", () => {
  const paper = getLoaderById("paper")!;
  const purpur = getLoaderById("purpur")!;
  const folia = getLoaderById("folia")!;
  const fabric = getLoaderById("fabric")!;
  const vanilla = getLoaderById("vanilla")!;
  const neoforge = getLoaderById("neoforge")!;

  // Same family reuses the world as-is.
  assert.equal(loaderSwitchNeedsWorldMigration(paper, purpur), false);
  assert.equal(loaderSwitchNeedsWorldMigration(paper, folia), false);
  assert.equal(loaderSwitchNeedsWorldMigration(fabric, vanilla), false);
  assert.equal(loaderSwitchNeedsWorldMigration(fabric, neoforge), false);
  assert.equal(loaderSwitchNeedsWorldMigration(vanilla, neoforge), false);
  assert.equal(loaderSwitchNeedsWorldMigration(paper, paper), false);

  // Bukkit → vanilla is the unsafe direction: the world needs migrating.
  assert.equal(loaderSwitchNeedsWorldMigration(paper, fabric), true);
  assert.equal(loaderSwitchNeedsWorldMigration(folia, vanilla), true);
  assert.equal(loaderSwitchNeedsWorldMigration(purpur, neoforge), true);

  // vanilla / mod → Bukkit is a SUPPORTED conversion: Paper adopts the world,
  // so it must never be flagged (regression guard for the review).
  assert.equal(loaderSwitchNeedsWorldMigration(fabric, paper), false);
  assert.equal(loaderSwitchNeedsWorldMigration(vanilla, paper), false);
  assert.equal(loaderSwitchNeedsWorldMigration(neoforge, folia), false);
});

test("worldStorageFamily puts Pumpkin's Anvil worlds in the vanilla family", () => {
  const pumpkin = getLoaderById("pumpkin")!;
  assert.equal(worldStorageFamily(pumpkin), "vanilla");
  assert.equal(loaderSwitchNeedsWorldMigration(getLoaderById("paper")!, pumpkin), true);
  assert.equal(loaderSwitchNeedsWorldMigration(pumpkin, getLoaderById("fabric")!), false);
});

test("loaderSupports grants runtime capabilities to every loader on the runtime", () => {
  const paper = getLoaderById("paper")!;
  const pumpkin = getLoaderById("pumpkin")!;
  assert.equal(loaderSupports(paper, "commandReplies"), true);
  assert.equal(loaderSupports(getLoaderById("vanilla")!, "catalogMods"), true);
  assert.equal(loaderSupports(pumpkin, "commandReplies"), false);
  assert.equal(loaderSupports(pumpkin, "catalogMods"), false);
  assert.equal(loaderSupports(pumpkin, "smartSleep"), false);
  // Per-loader and per-runtime grants combine.
  assert.equal(loaderSupports(paper, "tickMetrics"), true);
  assert.equal(loaderSupports(pumpkin, "rosterUuids"), true);
});

test("loaderSwitchEnv pins VERSION on a runtime that serves one version", () => {
  const pumpkin = getLoaderById("pumpkin")!;
  const fixed = loaderRuntime(pumpkin).fixedMinecraftVersion;
  assert.ok(fixed);
  assert.equal(loaderSwitchEnv(pumpkin).VERSION, fixed);
  assert.equal(loaderSwitchEnv(pumpkin).TYPE, "PUMPKIN");
  assert.equal("VERSION" in loaderSwitchEnv(getLoaderById("paper")!), false);
});

test("javaExtensionBlocker explains why spark or voice can't run", () => {
  assert.equal(javaExtensionBlocker(getLoaderById("paper")!, "run spark"), null);
  assert.equal(javaExtensionBlocker(getLoaderById("fabric")!, "run spark"), null);
  assert.match(
    javaExtensionBlocker(getLoaderById("vanilla")!, "run spark") ?? "",
    /^Vanilla has no plugin or mod surface\. Switch to Paper or a mod loader to run spark\.$/,
  );
  assert.match(
    javaExtensionBlocker(getLoaderById("pumpkin")!, "run spark") ?? "",
    /isn't a Java server/,
  );
});

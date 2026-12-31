import { test } from "node:test";
import assert from "node:assert/strict";

import {
  applyEnforcedEnv,
  classifyEnvKey,
  ENFORCED_ENV,
  isEnforcedEnvKey,
  isSettingAvailableFor,
  isWorldCreateEnvKey,
  MINECRAFT_HEAP_ENV_KEYS,
  SERVER_SETTINGS,
  settingsByCategory,
  settingUnavailableNote,
  WORLD_CREATE_ENV_KEYS,
} from "./server-env-spec.js";
import { validateEnvOverrides } from "./managed-env-service.js";

test("isEnforcedEnvKey matches identity/access + mod-hygiene keys case-insensitively", () => {
  assert.equal(isEnforcedEnvKey("ONLINE_MODE"), true);
  assert.equal(isEnforcedEnvKey("ENABLE_WHITELIST"), true);
  assert.equal(isEnforcedEnvKey(" enforce_whitelist "), true);
  // Mod reconciliation is a Beacon-owned invariant too (always wipe-and-resync
  // the mods dir to the declared MODRINTH_PROJECTS set).
  assert.equal(isEnforcedEnvKey("remove_old_mods"), true);
  assert.equal(isEnforcedEnvKey("DIFFICULTY"), false);
});

test("applyEnforcedEnv pins the invariants over any prior value", () => {
  const out = applyEnforcedEnv({
    ONLINE_MODE: "FALSE", // would allow name spoofing
    ENABLE_WHITELIST: "FALSE", // a stale, pre-invariant override
    DIFFICULTY: "hard",
  });
  assert.equal(out.ONLINE_MODE, "TRUE");
  assert.equal(out.ENABLE_WHITELIST, "TRUE");
  assert.equal(out.ENFORCE_WHITELIST, "TRUE");
  // Mods always reconcile: REMOVE_OLD_MODS is pinned on even when no caller set it.
  assert.equal(out.REMOVE_OLD_MODS, "TRUE");
  // Non-enforced keys pass through untouched.
  assert.equal(out.DIFFICULTY, "hard");
  // Matches the canonical map.
  assert.equal(out.ONLINE_MODE, ENFORCED_ENV.ONLINE_MODE);
  assert.equal(out.ENABLE_WHITELIST, ENFORCED_ENV.ENABLE_WHITELIST);
  assert.equal(out.REMOVE_OLD_MODS, ENFORCED_ENV.REMOVE_OLD_MODS);
});

test("validateEnvOverrides rejects enforced identity/access + mod-hygiene keys", () => {
  const result = validateEnvOverrides({ ONLINE_MODE: "FALSE" });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.rejected, ["ONLINE_MODE"]);
    assert.match(result.reason, /Beacon-managed identity and access settings/);
  }
  // REMOVE_OLD_MODS is no longer settable from any UI path (a pinned invariant).
  const mods = validateEnvOverrides({ REMOVE_OLD_MODS: "false" });
  assert.equal(mods.ok, false);
  if (!mods.ok) assert.deepEqual(mods.rejected, ["REMOVE_OLD_MODS"]);
});

test("validateEnvOverrides rejects unsafe LEVEL path segments", () => {
  for (const value of ["../backups", "/world", "World", "world_nether"]) {
    const result = validateEnvOverrides({ LEVEL: value });
    assert.equal(result.ok, false, `expected ${value} to be rejected`);
    if (!result.ok) {
      assert.deepEqual(result.rejected, ["LEVEL"]);
      assert.match(result.reason, /LEVEL must be a world name/);
    }
  }
});

test("validateEnvOverrides accepts valid LEVEL names and empty clears", () => {
  assert.deepEqual(validateEnvOverrides({ LEVEL: "frontier-2" }), { ok: true });
  assert.deepEqual(validateEnvOverrides({ LEVEL: "" }), { ok: true });
});

test("WORLD_CREATE_ENV_KEYS covers the world-owned generation keys", () => {
  for (const key of [
    "LEVEL",
    "SEED",
    "LEVEL_TYPE",
    "HARDCORE",
    "GENERATE_STRUCTURES",
    "GENERATOR_SETTINGS",
  ]) {
    assert.ok(
      (WORLD_CREATE_ENV_KEYS as readonly string[]).includes(key),
      `expected ${key} in WORLD_CREATE_ENV_KEYS`,
    );
  }
  // Live server rules must NOT be tagged world-create.
  assert.equal((WORLD_CREATE_ENV_KEYS as readonly string[]).includes("DIFFICULTY"), false);
  assert.equal((WORLD_CREATE_ENV_KEYS as readonly string[]).includes("MODE"), false);
  assert.equal(isWorldCreateEnvKey(" level_type "), true);
  assert.equal(isWorldCreateEnvKey("difficulty"), false);
});

test("MINECRAFT_HEAP_ENV_KEYS is catalog-derived source for container sizing", () => {
  assert.deepEqual(MINECRAFT_HEAP_ENV_KEYS, [
    "MEMORY",
    "INIT_MEMORY",
    "MAX_MEMORY",
  ]);
});

test("classifyEnvKey is the one ownership answer for every key kind", () => {
  assert.equal(classifyEnvKey("EULA"), "beacon-protected");
  assert.equal(classifyEnvKey("RCON_PASSWORD"), "beacon-protected");
  assert.equal(classifyEnvKey("ENABLE_WHITELIST"), "beacon-enforced");
  assert.equal(classifyEnvKey("online_mode"), "beacon-enforced");
  assert.equal(classifyEnvKey("SEED"), "world");
  assert.equal(classifyEnvKey("level"), "world");
  assert.equal(classifyEnvKey("MODRINTH_PROJECTS"), "loadout");
  assert.equal(classifyEnvKey("DIFFICULTY"), "loadout");
  assert.equal(classifyEnvKey("TYPE"), "loadout");
  // Allowlisted pseudo-key with a form field: loadout state, not internal.
  assert.equal(classifyEnvKey("BEACON_JAVA_VERSION"), "loadout");
  // Unrecognised BEACON_ keys are internal (stripped from container env).
  assert.equal(classifyEnvKey("BEACON_FUTURE_FLAG"), "beacon-internal");
  assert.equal(classifyEnvKey("SOME_MOD_FLAG"), "unknown");
});

test("isSettingAvailableFor hides removed settings on newer servers", () => {
  const announce = SERVER_SETTINGS.find(
    (s) => s.envKey === "ANNOUNCE_PLAYER_ACHIEVEMENTS",
  )!;
  assert.equal(announce.removedInMinecraft, "1.12");
  assert.equal(isSettingAvailableFor(announce, "1.11"), true);
  assert.equal(isSettingAvailableFor(announce, "1.12"), false);
  assert.equal(isSettingAvailableFor(announce, "26.1.2"), false);
  // Unknown / unparseable versions show everything.
  assert.equal(isSettingAvailableFor(announce, null), true);
  assert.equal(isSettingAvailableFor(announce, "LATEST"), true);
  assert.match(
    settingUnavailableNote(announce, "26.1.2") ?? "",
    /game rule since 1\.12/,
  );
  const removed = SERVER_SETTINGS.find((s) => s.envKey === "SPAWN_ANIMALS")!;
  assert.match(settingUnavailableNote(removed, "26.1.2") ?? "", /Removed in 1\.21\.2/);
});

test("server properties that became game rules are hidden from 1.21.9 on", () => {
  for (const key of ["PVP", "ALLOW_NETHER", "SPAWN_MONSTERS", "ENABLE_COMMAND_BLOCK"]) {
    const setting = SERVER_SETTINGS.find((s) => s.envKey === key)!;
    assert.equal(isSettingAvailableFor(setting, "1.21.8"), true, key);
    assert.equal(isSettingAvailableFor(setting, "26.3"), false, key);
    assert.ok(setting.gameRule, key);
  }
});

test("26.4 settings only show on servers that have them", () => {
  for (const key of ["ENABLE_LEGACY_STATUS", "KEY_ROTATION_PERIOD_SECONDS", "STATUS_CONTACT_DETAILS"]) {
    const setting = SERVER_SETTINGS.find((s) => s.envKey === key)!;
    assert.equal(isSettingAvailableFor(setting, "26.3"), false, key);
    assert.equal(isSettingAvailableFor(setting, "26.4.1"), true, key);
  }
});

test("smart sleep stays available on legacy servers through Beacon's fallback", () => {
  const pause = SERVER_SETTINGS.find(
    (s) => s.envKey === "PAUSE_WHEN_EMPTY_SECONDS",
  )!;
  assert.equal(pause.sinceMinecraft, undefined);
  assert.equal(isSettingAvailableFor(pause, "1.21.1"), true);
  assert.equal(isSettingAvailableFor(pause, "1.21.2"), true);
  assert.equal(isSettingAvailableFor(pause, "26.1.2"), true);
});

test("settingsByCategory filters by version but keeps present keys", () => {
  const flat = (groups: ReturnType<typeof settingsByCategory>) =>
    groups.flatMap((g) => g.settings.map((s) => s.envKey));

  // Modern server: dead knobs are gone.
  const modern = flat(settingsByCategory({ mcVersion: "26.1.2" }));
  assert.equal(modern.includes("ANNOUNCE_PLAYER_ACHIEVEMENTS"), false);
  assert.equal(modern.includes("SPAWN_ANIMALS"), false);
  assert.equal(modern.includes("DIFFICULTY"), true);

  // ...unless a value is still set: the operator needs the field to clear it.
  const withPresent = flat(
    settingsByCategory({
      mcVersion: "26.1.2",
      presentKeys: new Set(["SPAWN_ANIMALS"]),
    }),
  );
  assert.equal(withPresent.includes("SPAWN_ANIMALS"), true);

  // No version context: everything renders (legacy behaviour).
  const all = flat(settingsByCategory());
  assert.equal(all.includes("ANNOUNCE_PLAYER_ACHIEVEMENTS"), true);
});

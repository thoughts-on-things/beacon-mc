import { test } from "node:test";
import assert from "node:assert/strict";

import { applySmartSleepRuntimeEnv } from "./smart-sleep.js";
import {
  buildLoadout,
  captureCurrentAsLoadoutInput,
  computeApplyPlan,
  computeLoadoutDrift,
  computeOutOfBandEnvDrift,
  decideActiveLoadout,
  loadoutActivationPatch,
  missingLoadoutPins,
  resolveRecreateEnv,
  type Loadout,
} from "./loadouts.js";

function makeLoadout(overrides: Partial<Loadout> = {}): Loadout {
  return {
    id: "lo_test",
    name: "Vanilla Survival",
    description: null,
    worldName: "world",
    env: { DIFFICULTY: "normal", MAX_PLAYERS: "20" },
    modsEnv: "vantage:abc,worldedit:def",
    modConfig: [],
    clientMods: [],
    clientLoader: "",
    clientLoaderVersion: "",
    shared: false,
    clientPackName: null,
    clientPackSummary: null,
    clientPackHash: "",
    createdAt: 0,
    updatedAt: 0,
    createdByUserId: null,
    ...overrides,
  };
}

test("buildLoadout drops LEVEL and MODRINTH_PROJECTS from env", () => {
  assert.throws(
    () =>
      buildLoadout(
        {
          name: "x",
          description: null,
          worldName: "world",
          env: { LEVEL: "world" },
          modsEnv: "",
          createdByUserId: null,
        },
        { id: "lo_x", createdAt: 1, now: 1 },
      ),
    /LEVEL belongs to the loadout's worldName/,
  );
});

test("buildLoadout rejects a blank name", () => {
  assert.throws(
    () =>
      buildLoadout(
        {
          name: "   ",
          description: null,
          worldName: "world",
          env: {},
          modsEnv: "",
          createdByUserId: null,
        },
        { id: "lo_x", createdAt: 1, now: 1 },
      ),
    /loadout name is required/,
  );
});

test("buildLoadout rejects unsafe worldName values", () => {
  for (const worldName of ["../backups", "/world", "World", "world_the_end"]) {
    assert.throws(
      () =>
        buildLoadout(
          {
            name: "x",
            description: null,
            worldName,
            env: {},
            modsEnv: "",
            createdByUserId: null,
          },
          { id: "lo_x", createdAt: 1, now: 1 },
        ),
      /loadout worldName/,
      `expected ${worldName} to be rejected`,
    );
  }
});

test("buildLoadout rejects protected env keys", () => {
  assert.throws(
    () =>
      buildLoadout(
        {
          name: "x",
          description: null,
          worldName: "world",
          env: { EULA: "true" },
          modsEnv: "",
          createdByUserId: null,
        },
        { id: "lo_x", createdAt: 1, now: 1 },
      ),
    /protected env key/,
  );
});

test("buildLoadout rejects world-generation keys (owned by the world)", () => {
  for (const key of ["LEVEL_TYPE", "SEED", "HARDCORE", "GENERATE_STRUCTURES"]) {
    assert.throws(
      () =>
        buildLoadout(
          {
            name: "x",
            description: null,
            worldName: "world",
            env: { [key]: "x" },
            modsEnv: "",
            createdByUserId: null,
          },
          { id: "lo_x", createdAt: 1, now: 1 },
        ),
      /world-generation setting/,
      `expected ${key} to be rejected`,
    );
  }
});

test("buildLoadout silently strips enforced identity/access keys", () => {
  const built = buildLoadout(
    {
      name: "x",
      description: null,
      worldName: "world",
      env: {
        ONLINE_MODE: "FALSE",
        ENABLE_WHITELIST: "FALSE",
        ENFORCE_WHITELIST: "TRUE",
        DIFFICULTY: "hard",
      },
      modsEnv: "",
      createdByUserId: null,
    },
    { id: "lo_x", createdAt: 1, now: 1 },
  );
  assert.equal("ONLINE_MODE" in built.env, false);
  assert.equal("ENABLE_WHITELIST" in built.env, false);
  assert.equal("ENFORCE_WHITELIST" in built.env, false);
  assert.equal(built.env.DIFFICULTY, "hard");
});

test("loadoutActivationPatch clears stale world-generation keys", () => {
  const loadout = makeLoadout({ env: { DIFFICULTY: "easy" }, worldName: "frontier" });
  const patch = loadoutActivationPatch(loadout, {
    DIFFICULTY: "hard",
    LEVEL_TYPE: "minecraft:flat",
    SEED: "123",
    MAX_PLAYERS: "20",
  });
  // Live keys the loadout doesn't set are cleared...
  assert.equal(patch.MAX_PLAYERS, "");
  // ...including world-owned generation keys: they only matter during the
  // recreate that generates a world, and the staged-world overlay (spread
  // over this patch) re-supplies them for exactly that recreate. Leaving
  // them in managed env leaked a previous world's SEED into the next
  // world's first generation.
  assert.equal(patch.LEVEL_TYPE, "");
  assert.equal(patch.SEED, "");
  // LEVEL still comes from the loadout's worldName.
  assert.equal(patch.LEVEL, "frontier");
});

test("buildLoadout canonicalises modsEnv via parse/serialize round trip", () => {
  const built = buildLoadout(
    {
      name: "x",
      description: "  ",
      worldName: "  world  ",
      env: { MAX_PLAYERS: "10", FOO: "" }, // empty values dropped
      modsEnv: " vantage:abc ,, worldedit:def ", // whitespace + empty token tolerated
      createdByUserId: null,
    },
    { id: "lo_x", createdAt: 5, now: 9 },
  );
  assert.equal(built.modsEnv, "vantage:abc,worldedit:def");
  assert.equal(built.worldName, "world");
  assert.equal(built.description, null);
  assert.deepEqual(built.env, { MAX_PLAYERS: "10" });
});

test("computeLoadoutDrift reports inSync when state matches", () => {
  const loadout = makeLoadout();
  const drift = computeLoadoutDrift(loadout, {
    managedEnv: { DIFFICULTY: "normal", MAX_PLAYERS: "20", LEVEL: "world" },
    modsEnv: "vantage:abc,worldedit:def",
    worldName: "world",
  });
  assert.equal(drift.inSync, true);
  assert.equal(drift.worldChanged, false);
  assert.equal(drift.modsChanged, false);
  assert.deepEqual(drift.envChangedKeys, []);
});

test("computeLoadoutDrift flags world swap", () => {
  const drift = computeLoadoutDrift(makeLoadout(), {
    managedEnv: { DIFFICULTY: "normal", MAX_PLAYERS: "20" },
    modsEnv: "vantage:abc,worldedit:def",
    worldName: "frontier",
  });
  assert.equal(drift.worldChanged, true);
  assert.equal(drift.inSync, false);
});

test("computeLoadoutDrift normalises mods diff order-insensitively", () => {
  const loadout = makeLoadout({ modsEnv: "a:1,b:2" });
  const driftSame = computeLoadoutDrift(loadout, {
    managedEnv: loadout.env,
    modsEnv: " a:1 , b:2 ",
    worldName: loadout.worldName,
  });
  assert.equal(driftSame.modsChanged, false);

  const driftDifferent = computeLoadoutDrift(loadout, {
    managedEnv: loadout.env,
    modsEnv: "a:1,b:3",
    worldName: loadout.worldName,
  });
  assert.equal(driftDifferent.modsChanged, true);
});

test("computeLoadoutDrift reports per-env-key change list", () => {
  const drift = computeLoadoutDrift(makeLoadout(), {
    managedEnv: { DIFFICULTY: "hard", MAX_PLAYERS: "20", MEMORY: "4G" },
    modsEnv: "vantage:abc,worldedit:def",
    worldName: "world",
  });
  assert.deepEqual(drift.envChangedKeys, ["DIFFICULTY", "MEMORY"]);
});

test("computeLoadoutDrift flags modConfig drift against the applied snapshot", () => {
  const loadout = makeLoadout({
    modConfig: [
      {
        slug: "sodium",
        path: "sodium.properties",
        format: "properties",
        values: { fps: "60" },
      },
    ],
  });
  const base = {
    managedEnv: loadout.env,
    modsEnv: loadout.modsEnv,
    worldName: loadout.worldName,
  };
  // Applied snapshot has no config → declared config is unapplied drift.
  const drifted = computeLoadoutDrift(loadout, {
    ...base,
    appliedModConfig: [],
  });
  assert.equal(drifted.modConfigChanged, true);
  assert.equal(drifted.inSync, false);
  // Same config already applied → no drift.
  const synced = computeLoadoutDrift(loadout, {
    ...base,
    appliedModConfig: loadout.modConfig,
  });
  assert.equal(synced.modConfigChanged, false);
  assert.equal(synced.inSync, true);
});

test("computeLoadoutDrift ignores modConfig when no applied snapshot is given", () => {
  const loadout = makeLoadout({
    modConfig: [
      { slug: "sodium", path: "sodium.properties", format: "properties", values: { fps: "60" } },
    ],
  });
  const drift = computeLoadoutDrift(loadout, {
    managedEnv: loadout.env,
    modsEnv: loadout.modsEnv,
    worldName: loadout.worldName,
  });
  assert.equal(drift.modConfigChanged, false);
  assert.equal(drift.inSync, true);
});

test("loadoutActivationPatch clears stale managed keys", () => {
  const loadout = makeLoadout({
    env: { DIFFICULTY: "easy", MOTD: "Welcome" },
    modsEnv: "vantage:abc",
    worldName: "frontier",
  });
  const patch = loadoutActivationPatch(loadout, {
    DIFFICULTY: "hard",
    MAX_PLAYERS: "20",
    PVP: "true",
    LEVEL: "old",
    MODRINTH_PROJECTS: "worldedit",
  });
  // Old keys not in the loadout get an empty value = delete.
  assert.equal(patch.MAX_PLAYERS, "");
  assert.equal(patch.PVP, "");
  // Loadout keys are written.
  assert.equal(patch.DIFFICULTY, "easy");
  assert.equal(patch.MOTD, "Welcome");
  // World + mods derived from the loadout's own fields.
  assert.equal(patch.LEVEL, "frontier");
  assert.equal(patch.MODRINTH_PROJECTS, "vantage:abc");
});

test("loadoutActivationPatch never tries to clear protected keys", () => {
  const loadout = makeLoadout({ env: {} });
  const patch = loadoutActivationPatch(loadout, {
    EULA: "true",
    RCON_PASSWORD: "secret",
    DIFFICULTY: "normal",
  });
  assert.equal("EULA" in patch, false);
  assert.equal("RCON_PASSWORD" in patch, false);
  assert.equal(patch.DIFFICULTY, "");
});

test("computeLoadoutDrift ignores enforced identity/access keys", () => {
  const loadout = makeLoadout({ env: { DIFFICULTY: "normal" } });
  const drift = computeLoadoutDrift(loadout, {
    managedEnv: {
      DIFFICULTY: "normal",
      ONLINE_MODE: "TRUE",
      ENABLE_WHITELIST: "TRUE",
      ENFORCE_WHITELIST: "TRUE",
    },
    modsEnv: loadout.modsEnv,
    worldName: loadout.worldName,
  });
  assert.equal(drift.inSync, true);
  assert.deepEqual(drift.envChangedKeys, []);
});

test("loadoutActivationPatch skips enforced identity/access keys", () => {
  const loadout = makeLoadout({
    env: {
      DIFFICULTY: "easy",
      ONLINE_MODE: "FALSE",
      ENABLE_WHITELIST: "FALSE",
    },
  });
  const patch = loadoutActivationPatch(loadout, {
    DIFFICULTY: "hard",
    ONLINE_MODE: "TRUE",
    ENABLE_WHITELIST: "TRUE",
    ENFORCE_WHITELIST: "TRUE",
  });
  assert.equal(patch.DIFFICULTY, "easy");
  assert.equal("ONLINE_MODE" in patch, false);
  assert.equal("ENABLE_WHITELIST" in patch, false);
  assert.equal("ENFORCE_WHITELIST" in patch, false);
});

test("captureCurrentAsLoadoutInput strips enforced identity/access keys", () => {
  const input = captureCurrentAsLoadoutInput(
    {
      name: "snapshot",
      description: null,
      managedEnv: {
        ONLINE_MODE: "TRUE",
        ENABLE_WHITELIST: "TRUE",
        ENFORCE_WHITELIST: "TRUE",
        DIFFICULTY: "hard",
      },
      modsEnv: "",
      worldName: "world",
    },
    null,
  );
  assert.equal("ONLINE_MODE" in input.env, false);
  assert.equal("ENABLE_WHITELIST" in input.env, false);
  assert.equal("ENFORCE_WHITELIST" in input.env, false);
  assert.equal(input.env.DIFFICULTY, "hard");
});

test("captureCurrentAsLoadoutInput strips protected control-plane keys (live-env capture)", () => {
  // Capturing from the live container env (not just managed overrides) surfaces
  // EULA/RCON_* — buildLoadout rejects those, so capture must drop them.
  const input = captureCurrentAsLoadoutInput(
    {
      name: "snapshot",
      description: null,
      managedEnv: {
        EULA: "TRUE",
        RCON_PASSWORD: "secret",
        DIFFICULTY: "hard",
      },
      modsEnv: "",
      worldName: "world",
    },
    null,
  );
  assert.equal("EULA" in input.env, false);
  assert.equal("RCON_PASSWORD" in input.env, false);
  assert.equal(input.env.DIFFICULTY, "hard");
  // The captured input must round-trip through buildLoadout without throwing.
  const built = buildLoadout(input, { id: "lo_x", createdAt: 1, now: 1 });
  assert.equal(built.env.DIFFICULTY, "hard");
});

test("captureCurrentAsLoadoutInput strips LEVEL and MODRINTH_PROJECTS from env", () => {
  const input = captureCurrentAsLoadoutInput(
    {
      name: "snapshot",
      description: null,
      managedEnv: {
        LEVEL: "world",
        MODRINTH_PROJECTS: "a:1",
        DIFFICULTY: "hard",
        FOO: "",
      },
      modsEnv: "a:1",
      worldName: "world",
    },
    "user_1",
  );
  assert.deepEqual(input.env, { DIFFICULTY: "hard" });
  assert.equal(input.modsEnv, "a:1");
  assert.equal(input.worldName, "world");
  assert.equal(input.createdByUserId, "user_1");
});

test("captureCurrentAsLoadoutInput drops every Beacon-owned key from a post-apply cache (Import live changes)", () => {
  // The managed-env cache after any apply: applyEnforcedEnv stamps all four
  // enforced invariants, LEVEL/MODRINTH ride it, and a generation recreate can
  // leave a world-owned SEED behind. "Import live changes" feeds this whole map
  // back through loadouts.save — the capture must strip everything a loadout
  // can't carry, or the round-trip dead-ends on "managed env can't be modified".
  const input = captureCurrentAsLoadoutInput(
    {
      name: "snapshot",
      description: null,
      managedEnv: {
        DIFFICULTY: "hard",
        MOTD: "Hi",
        ONLINE_MODE: "TRUE",
        ENABLE_WHITELIST: "TRUE",
        ENFORCE_WHITELIST: "TRUE",
        REMOVE_OLD_MODS: "TRUE",
        LEVEL: "world",
        SEED: "123",
        MODRINTH_PROJECTS: "sodium:1",
      },
      modsEnv: "sodium:1",
      worldName: "world",
    },
    null,
  );
  // Only the curated settings survive into the loadout env.
  assert.deepEqual(input.env, { DIFFICULTY: "hard", MOTD: "Hi" });
  assert.equal(input.modsEnv, "sodium:1");
  assert.equal(input.worldName, "world");
  // And the captured input round-trips through buildLoadout (what loadouts.save
  // persists) without throwing on a Beacon-owned key.
  const built = buildLoadout(input, { id: "lo_x", createdAt: 1, now: 1 });
  assert.deepEqual(built.env, { DIFFICULTY: "hard", MOTD: "Hi" });
});

const SEED = {
  name: "Default",
  description: null,
  managedEnv: { DIFFICULTY: "hard", LEVEL: "world", ENFORCE_WHITELIST: "true" },
  modsEnv: "sodium:1",
  worldName: "world",
};

test("decideActiveLoadout keeps a valid active pointer", () => {
  const loadouts = [makeLoadout({ id: "lo_a" }), makeLoadout({ id: "lo_b" })];
  const d = decideActiveLoadout(loadouts, "lo_b", SEED);
  assert.deepEqual(d, { kind: "keep", id: "lo_b" });
});

test("decideActiveLoadout adopts a loadout only when it matches live state", () => {
  // A loadout whose env/mods/world mirror the live seed exactly.
  const matching = makeLoadout({
    id: "lo_match",
    updatedAt: 100,
    env: { DIFFICULTY: "hard" },
    modsEnv: "sodium:1",
    worldName: "world",
  });
  // Newer, but a different config: adopting it would make it the replace
  // base for the next edit — a silent server flip.
  const newerExperiment = makeLoadout({
    id: "lo_experiment",
    updatedAt: 200,
    env: { DIFFICULTY: "peaceful", TYPE: "FABRIC" },
  });
  assert.deepEqual(
    decideActiveLoadout([matching, newerExperiment], null, SEED),
    { kind: "activate", id: "lo_match" },
  );
});

test("decideActiveLoadout captures live state when no saved loadout matches it", () => {
  const loadouts = [
    makeLoadout({ id: "lo_old", updatedAt: 100 }),
    makeLoadout({ id: "lo_new", updatedAt: 200 }),
  ];
  const d = decideActiveLoadout(loadouts, null, SEED, "user_1");
  assert.equal(d.kind, "create");
  if (d.kind !== "create") return;
  assert.deepEqual(d.input.env, { DIFFICULTY: "hard" });
  assert.equal(d.input.worldName, "world");
});

test("decideActiveLoadout captures live state when the pointer is stale and nothing matches", () => {
  const loadouts = [makeLoadout({ id: "lo_real", updatedAt: 5 })];
  const d = decideActiveLoadout(loadouts, "lo_deleted", SEED);
  assert.equal(d.kind, "create");
});

test("decideActiveLoadout prefers the newest among multiple live-matching loadouts", () => {
  const a = makeLoadout({
    id: "lo_a",
    updatedAt: 10,
    env: { DIFFICULTY: "hard" },
    modsEnv: "sodium:1",
    worldName: "world",
  });
  const b = makeLoadout({
    id: "lo_b",
    updatedAt: 20,
    env: { DIFFICULTY: "hard" },
    modsEnv: "sodium:1",
    worldName: "world",
  });
  assert.deepEqual(decideActiveLoadout([a, b], null, SEED), {
    kind: "activate",
    id: "lo_b",
  });
});

test("decideActiveLoadout creates a default from live state when none exist", () => {
  const d = decideActiveLoadout([], null, SEED, "user_1");
  assert.equal(d.kind, "create");
  if (d.kind !== "create") return;
  // World-owned (LEVEL) + enforced (ENFORCE_WHITELIST) keys are stripped.
  assert.deepEqual(d.input.env, { DIFFICULTY: "hard" });
  assert.equal(d.input.modsEnv, "sodium:1");
  assert.equal(d.input.worldName, "world");
  assert.equal(d.input.createdByUserId, "user_1");
});

test("computeOutOfBandEnvDrift reports live managed keys the cache never applied", () => {
  const drift = computeOutOfBandEnvDrift(
    { DIFFICULTY: "hard" },
    {
      DIFFICULTY: "hard", // applied, matches
      MOTD: "From .env", // managed namespace, never applied → stowaway
      PATH: "/usr/bin", // OS env: not Beacon's to police
      EULA: "TRUE", // protected: pinned elsewhere
      LEVEL: "world", // itzg default world ≡ unset; quiet
    },
  );
  assert.deepEqual(drift, [{ key: "MOTD", applied: "", live: "From .env" }]);
});

// ---- computeApplyPlan (the terraform plan) ----

test("computeApplyPlan diffs the derived desired state against live", () => {
  const plan = computeApplyPlan(
    makeLoadout({
      env: { TYPE: "FABRIC", VERSION: "1.21.4", DIFFICULTY: "normal" },
      worldName: "frontier",
      modsEnv: "sodium:1",
    }),
    // The cache carries a key the loadout doesn't declare → removed.
    { TYPE: "PAPER", VERSION: "1.21.4", JVM_OPTS: "-Xfoo" },
    // Live container state.
    {
      TYPE: "PAPER",
      VERSION: "1.21.4",
      JVM_OPTS: "-Xfoo",
      LEVEL: "world",
      MODRINTH_PROJECTS: "",
    },
  );
  assert.deepEqual(plan, [
    { key: "DIFFICULTY", from: "", to: "normal", action: "set" },
    { key: "JVM_OPTS", from: "-Xfoo", to: "", action: "remove" },
    { key: "LEVEL", from: "world", to: "frontier", action: "change" },
    { key: "MODRINTH_PROJECTS", from: "", to: "sodium:1", action: "set" },
    { key: "TYPE", from: "PAPER", to: "FABRIC", action: "change" },
  ]);
});

test("computeApplyPlan surfaces a modConfig-only change as a plan entry", () => {
  const loadout = makeLoadout({
    env: { TYPE: "PAPER", VERSION: "1.21.4" },
    worldName: "world",
    modsEnv: "a:1",
    modConfig: [
      {
        slug: "sodium",
        path: "sodium.properties",
        format: "properties",
        values: { fps: "60" },
      },
    ],
  });
  const live = {
    TYPE: "PAPER",
    VERSION: "1.21.4",
    LEVEL: "world",
    MODRINTH_PROJECTS: "a:1",
  };
  // Env/world/mods all match live, but the applied snapshot has no config →
  // the plan is non-empty so the editor offers Apply.
  const plan = computeApplyPlan(
    loadout,
    { TYPE: "PAPER", VERSION: "1.21.4" },
    live,
    [],
  );
  assert.deepEqual(plan, [
    { key: "mod config", from: "applied", to: "updated", action: "change" },
  ]);
  // Same config already applied → empty plan (no false Apply prompt).
  const synced = computeApplyPlan(
    loadout,
    { TYPE: "PAPER", VERSION: "1.21.4" },
    live,
    loadout.modConfig,
  );
  assert.deepEqual(synced, []);
});

test("computeApplyPlan is empty when the loadout matches live", () => {
  const plan = computeApplyPlan(
    makeLoadout({
      env: { TYPE: "PAPER", VERSION: "1.21.4" },
      worldName: "world",
      modsEnv: "a:1,b:2",
    }),
    { TYPE: "PAPER", VERSION: "1.21.4" },
    {
      TYPE: "PAPER",
      VERSION: "1.21.4",
      LEVEL: "world",
      // Same mod set, different order: canonicalisation keeps it quiet.
      MODRINTH_PROJECTS: "b:2,a:1",
    },
  );
  assert.deepEqual(plan, []);
});

// ---- missingLoadoutPins (loadout completeness) ----

test("missingLoadoutPins reports absent or blank TYPE/VERSION", () => {
  assert.deepEqual(missingLoadoutPins(makeLoadout({ env: {} })), [
    "TYPE",
    "VERSION",
  ]);
  assert.deepEqual(
    missingLoadoutPins(makeLoadout({ env: { TYPE: "PAPER", VERSION: " " } })),
    ["VERSION"],
  );
  assert.deepEqual(
    missingLoadoutPins(
      makeLoadout({ env: { TYPE: "FABRIC", VERSION: "1.21.4" } }),
    ),
    [],
  );
});

// ---- resolveRecreateEnv (the terraform inversion core) ----

test("resolveRecreateEnv passes the delta through verbatim with no active loadout", () => {
  const r = resolveRecreateEnv(null, { DIFFICULTY: "hard", FOO: "" }, { MOTD: "x" });
  assert.deepEqual(r.effectivePatch, { DIFFICULTY: "hard", FOO: "" });
  assert.equal(r.loadoutUpdate, null);
});

test("resolveRecreateEnv folds a curated edit into the loadout (write-through)", () => {
  const active = makeLoadout({
    env: { DIFFICULTY: "normal", MAX_PLAYERS: "20" },
    modsEnv: "a:1",
    worldName: "world",
  });
  const r = resolveRecreateEnv(
    active,
    { DIFFICULTY: "hard" },
    { DIFFICULTY: "normal", MAX_PLAYERS: "20", LEVEL: "world", MODRINTH_PROJECTS: "a:1" },
  );
  // The loadout now owns the edit; other owned fields are unchanged.
  assert.deepEqual(r.loadoutUpdate, {
    env: { DIFFICULTY: "hard", MAX_PLAYERS: "20" },
    worldName: "world",
    modsEnv: "a:1",
  });
  // The applied patch is the full loadout (replace base) + LEVEL/MODRINTH.
  assert.equal(r.effectivePatch.DIFFICULTY, "hard");
  assert.equal(r.effectivePatch.MAX_PLAYERS, "20");
  assert.equal(r.effectivePatch.LEVEL, "world");
  assert.equal(r.effectivePatch.MODRINTH_PROJECTS, "a:1");
});

test("resolveRecreateEnv clears a loadout key when the edit empties it", () => {
  const active = makeLoadout({ env: { DIFFICULTY: "hard", MOTD: "Hi" } });
  const r = resolveRecreateEnv(active, { MOTD: "" }, { DIFFICULTY: "hard", MOTD: "Hi" });
  assert.deepEqual(r.loadoutUpdate?.env, { DIFFICULTY: "hard" });
  // Replace base clears the dropped key on the container too.
  assert.equal(r.effectivePatch.MOTD, "");
  assert.equal(r.effectivePatch.DIFFICULTY, "hard");
});

test("resolveRecreateEnv routes world-owned keys to the overlay, never the loadout", () => {
  const active = makeLoadout({ env: { DIFFICULTY: "hard" }, worldName: "world" });
  const r = resolveRecreateEnv(
    active,
    { SEED: "123", LEVEL_TYPE: "minecraft:flat" },
    { DIFFICULTY: "hard" },
  );
  // World-generation keys are owned by the world, not stored in the loadout.
  assert.equal(r.loadoutUpdate, null);
  // ...but they still ride the container as a one-time generation overlay.
  assert.equal(r.effectivePatch.SEED, "123");
  assert.equal(r.effectivePatch.LEVEL_TYPE, "minecraft:flat");
});

test("resolveRecreateEnv folds LEVEL into worldName and MODRINTH_PROJECTS into modsEnv", () => {
  const active = makeLoadout({ worldName: "world", modsEnv: "a:1" });
  const r = resolveRecreateEnv(
    active,
    { LEVEL: "frontier", MODRINTH_PROJECTS: " b:2 ,, a:1 " },
    {},
  );
  assert.equal(r.loadoutUpdate?.worldName, "frontier");
  // Canonicalised through parse/serialize.
  assert.equal(r.loadoutUpdate?.modsEnv, "b:2,a:1");
  assert.equal(r.effectivePatch.LEVEL, "frontier");
  assert.equal(r.effectivePatch.MODRINTH_PROJECTS, "b:2,a:1");
});

test("resolveRecreateEnv never stores protected/enforced keys and skips the write when only those change", () => {
  const active = makeLoadout({ env: { DIFFICULTY: "hard" } });
  const r = resolveRecreateEnv(
    active,
    { EULA: "true", ENABLE_WHITELIST: "FALSE" },
    { DIFFICULTY: "hard" },
  );
  assert.equal(r.loadoutUpdate, null);
  assert.equal("EULA" in r.effectivePatch, false);
  assert.equal("ENABLE_WHITELIST" in r.effectivePatch, false);
});

test("resolveRecreateEnv with an empty delta is a no-op write but still derives the replace base", () => {
  const active = makeLoadout({
    env: { DIFFICULTY: "hard", MOTD: "Hi" },
    modsEnv: "a:1",
    worldName: "world",
  });
  const r = resolveRecreateEnv(active, {}, { DIFFICULTY: "hard", STALE: "x" });
  assert.equal(r.loadoutUpdate, null);
  // The loadout is the desired state: its keys are set, the stale managed key
  // it doesn't declare is cleared.
  assert.equal(r.effectivePatch.DIFFICULTY, "hard");
  assert.equal(r.effectivePatch.MOTD, "Hi");
  assert.equal(r.effectivePatch.STALE, "");
  assert.equal(r.effectivePatch.LEVEL, "world");
});

// ---- computeOutOfBandEnvDrift ----

test("computeOutOfBandEnvDrift reports live container values that diverge from the last-applied cache", () => {
  // The compose-revert shape: Beacon applied Fabric 1.21.1, then an external
  // `docker compose up` rebuilt the container from .env as Paper 26.1.2.
  const drift = computeOutOfBandEnvDrift(
    {
      TYPE: "FABRIC",
      VERSION: "1.21.1",
      LEVEL: "modded_121",
      MODRINTH_PROJECTS: "sodium:abc",
      ENABLE_WHITELIST: "TRUE", // enforced — never reported
      BEACON_JAVA_VERSION: "21", // internal pseudo-key — never in the container
    },
    {
      TYPE: "PAPER",
      VERSION: "26.1.2",
      LEVEL: "world",
      PATH: "/usr/bin", // live-only image env is not drift
    },
  );
  assert.deepEqual(
    drift.map((d) => d.key),
    ["LEVEL", "MODRINTH_PROJECTS", "TYPE", "VERSION"],
  );
  const type = drift.find((d) => d.key === "TYPE");
  assert.deepEqual(type, { key: "TYPE", applied: "FABRIC", live: "PAPER" });
});

test("computeOutOfBandEnvDrift is empty when the container matches what was applied", () => {
  const applied = { TYPE: "FABRIC", VERSION: "1.21.1", LEVEL: "modded_121" };
  const live = { ...applied, PATH: "/usr/bin", EULA: "TRUE" };
  assert.deepEqual(computeOutOfBandEnvDrift(applied, live), []);
});

test("computeOutOfBandEnvDrift treats an unset live LEVEL as the default world", () => {
  assert.deepEqual(
    computeOutOfBandEnvDrift({ LEVEL: "world", TYPE: "PAPER" }, { TYPE: "PAPER" }),
    [],
  );
  // ...but a non-default applied LEVEL missing from the container IS drift.
  assert.equal(
    computeOutOfBandEnvDrift({ LEVEL: "modded_121" }, {}).length,
    1,
  );
});

test("computeOutOfBandEnvDrift canonicalises MODRINTH_PROJECTS before comparing", () => {
  assert.deepEqual(
    computeOutOfBandEnvDrift(
      { MODRINTH_PROJECTS: "sodium:abc, lithium:def" },
      { MODRINTH_PROJECTS: "lithium:def,sodium:abc" },
    ),
    [],
  );
});

test("computeOutOfBandEnvDrift stays quiet before anything was ever applied", () => {
  // Fresh install: empty last-applied cache, compose-provided live env.
  // Nothing recreated anything — the whole .env must not read as stowaways.
  assert.deepEqual(
    computeOutOfBandEnvDrift(
      {},
      { TYPE: "PAPER", VERSION: "26.1.2", MOTD: "From .env" },
    ),
    [],
  );
});

test("computeApplyPlan lists stowaway removals the cache never tracked", () => {
  // A live managed-namespace key in neither the cache nor the loadout (the
  // compose-seeded stowaway): the apply's derivation removes it, so the plan
  // must say so instead of showing "no changes" for a disruptive recreate.
  const plan = computeApplyPlan(
    makeLoadout({
      env: { TYPE: "PAPER", VERSION: "1.21.4" },
      worldName: "world",
      modsEnv: "",
    }),
    { TYPE: "PAPER", VERSION: "1.21.4" },
    {
      TYPE: "PAPER",
      VERSION: "1.21.4",
      LEVEL: "world",
      MOTD: "From .env", // live-only managed key → removed by the apply
      PATH: "/usr/bin", // image env: not Beacon's to police
      ENABLE_WHITELIST: "TRUE", // enforced: re-pinned, never planned
    },
  );
  assert.deepEqual(plan, [
    { key: "MOTD", from: "From .env", to: "", action: "remove" },
  ]);
});

test("smart sleep's own defaults are neither a planned change nor drift", () => {
  // A recreate stamps these on the container when the loadout doesn't declare
  // them. Reading them as stowaways made every plan ask for another restart.
  for (const VERSION of ["26.3", "1.21.1"]) {
    const env = { TYPE: "FABRIC", VERSION };
    const live = Object.fromEntries(
      applySmartSleepRuntimeEnv(Object.entries(env).map(([k, v]) => `${k}=${v}`), env)
        .map((entry) => entry.split("=") as [string, string]),
    );
    const plan = computeApplyPlan(makeLoadout({ env, modsEnv: "" }), env, live);
    assert.deepEqual(plan, [], VERSION);
    assert.deepEqual(computeOutOfBandEnvDrift(env, live), [], VERSION);
  }

  // A value nobody declared and Beacon didn't stamp still is.
  const live = { TYPE: "FABRIC", VERSION: "26.3", PAUSE_WHEN_EMPTY_SECONDS: "300" };
  assert.deepEqual(
    computeOutOfBandEnvDrift({ TYPE: "FABRIC", VERSION: "26.3" }, live).map((d) => d.key),
    ["PAUSE_WHEN_EMPTY_SECONDS"],
  );
});

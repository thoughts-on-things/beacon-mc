import { test } from "node:test";
import assert from "node:assert/strict";

import {
  envOverridesForStagedWorld,
  stagedWorldSchema,
  type StagedWorld,
} from "./worlds-service.js";

function makeStaged(overrides: Partial<StagedWorld> = {}): StagedWorld {
  return {
    name: "frontier",
    seed: null,
    levelType: "minecraft:normal",
    hardcore: false,
    generateStructures: true,
    generatorSettings: "",
    createdAt: 0,
    createdByUserId: null,
    ...overrides,
  };
}

test("envOverridesForStagedWorld projects only world-generation keys", () => {
  const env = envOverridesForStagedWorld(
    makeStaged({ seed: "  -42 ", levelType: "minecraft:flat", hardcore: true }),
  );
  assert.equal(env.LEVEL, "frontier");
  assert.equal(env.LEVEL_TYPE, "minecraft:flat");
  assert.equal(env.HARDCORE, "TRUE");
  assert.equal(env.GENERATE_STRUCTURES, "TRUE");
  assert.equal(env.SEED, "-42");
  // Live server rules are NOT a world's to set — they stay server-wide.
  assert.equal("MODE" in env, false);
  assert.equal("DIFFICULTY" in env, false);
});

test("envOverridesForStagedWorld clears seed/generator when blank (random)", () => {
  const env = envOverridesForStagedWorld(makeStaged({ seed: "   " }));
  // Empty values tell the managed-env merge to drop the override.
  assert.equal(env.SEED, "");
  assert.equal(env.GENERATOR_SETTINGS, "");
});

test("stagedWorldSchema upgrades pre-existing rows (old gamemode/difficulty shape)", () => {
  // A row written before this change carried gamemode/difficulty and no
  // hardcore/generateStructures. It must still parse: unknown keys dropped,
  // new keys defaulted.
  const legacy = {
    name: "old",
    seed: "7",
    levelType: "DEFAULT",
    gamemode: "creative",
    difficulty: "hard",
    createdAt: 1,
    createdByUserId: null,
  };
  const parsed = stagedWorldSchema.parse(legacy);
  assert.equal(parsed.hardcore, false);
  assert.equal(parsed.generateStructures, true);
  assert.equal(parsed.generatorSettings, "");
  assert.equal("gamemode" in parsed, false);
  assert.equal("difficulty" in parsed, false);
  // The legacy ALL-CAPS itzg spelling normalizes to the modern form on read.
  assert.equal(parsed.levelType, "minecraft:normal");
});

test("stagedWorldSchema normalizes every legacy level-type spelling", () => {
  const parse = (levelType: string) =>
    stagedWorldSchema.parse({
      name: "w",
      seed: null,
      levelType,
      createdAt: 1,
      createdByUserId: null,
    }).levelType;
  assert.equal(parse("FLAT"), "minecraft:flat");
  assert.equal(parse("LARGEBIOMES"), "minecraft:large_biomes");
  assert.equal(parse("AMPLIFIED"), "minecraft:amplified");
  // Modern values pass through untouched; unknowns fall back to normal.
  assert.equal(parse("minecraft:flat"), "minecraft:flat");
  assert.equal(parse("BUFFET"), "minecraft:normal");
});

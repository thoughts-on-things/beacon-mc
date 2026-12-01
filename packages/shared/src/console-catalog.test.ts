import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CATALOG_COMMAND_NAMES,
  lookupCommandSpec,
} from "./console-catalog.js";

test("looks up a command by name", () => {
  const spec = lookupCommandSpec("gamemode");
  assert.equal(spec?.name, "gamemode");
  assert.equal(spec?.params?.[0]?.options?.[0], "survival");
});

test("resolves aliases to their canonical spec", () => {
  assert.equal(lookupCommandSpec("tp")?.name, "teleport");
  assert.equal(lookupCommandSpec("xp")?.name, "experience");
  assert.equal(lookupCommandSpec("msg")?.name, "tell");
});

test("lookup is case-insensitive", () => {
  assert.equal(lookupCommandSpec("GameMode")?.name, "gamemode");
});

test("unknown verbs return undefined", () => {
  assert.equal(lookupCommandSpec("definitelynotacommand"), undefined);
});

test("catalog names include canonical names and aliases, sorted & unique", () => {
  assert.ok(CATALOG_COMMAND_NAMES.includes("gamemode"));
  assert.ok(CATALOG_COMMAND_NAMES.includes("tp"));
  const sorted = [...CATALOG_COMMAND_NAMES].sort();
  assert.deepEqual([...CATALOG_COMMAND_NAMES], sorted);
  assert.equal(new Set(CATALOG_COMMAND_NAMES).size, CATALOG_COMMAND_NAMES.length);
});

test("time models a previous-token-dependent enum", () => {
  const spec = lookupCommandSpec("time");
  const value = spec?.params?.[1];
  assert.deepEqual(value?.optionsByPrev?.set, ["day", "night", "noon", "midnight"]);
});

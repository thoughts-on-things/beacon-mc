import { test } from "node:test";
import assert from "node:assert/strict";
import { getCompletions, ghostSuffix } from "./console-complete.js";

const ctx = {
  serverCommands: ["essentials:home", "warp", "gamemode"],
  players: ["Alice", "Bob", "Notch"],
};

function values(input: string, caret = input.length, c = ctx): string[] {
  return getCompletions(input, caret, c).items.map((i) => i.value);
}

test("completes verbs from the static catalog by prefix", () => {
  const items = getCompletions("game", 4, {}).items;
  assert.ok(items.some((i) => i.value === "gamemode"));
  assert.equal(items[0]!.kind, "command");
  assert.equal(items[0]!.detail, "Set a player's game mode");
});

test("merges harvested server commands into verb completion", () => {
  const vals = values("wa", 2);
  assert.ok(vals.includes("warp"));
});

test("dedupes a harvested command that already exists in the catalog", () => {
  const vals = values("gamemod", 7);
  assert.equal(vals.filter((v) => v === "gamemode").length, 1);
});

test("flags managed and dangerous verbs in completion", () => {
  const op = getCompletions("op", 2, {}).items.find((i) => i.value === "op");
  assert.equal(op?.managed, true);
  assert.equal(op?.dangerous, true);
});

test("completes a first-arg enum", () => {
  const vals = values("gamemode ");
  assert.deepEqual(vals, ["survival", "creative", "adventure", "spectator"]);
});

test("filters an enum by the partial token", () => {
  assert.deepEqual(values("gamemode s"), ["survival", "spectator"]);
});

test("completes a previous-token-dependent enum", () => {
  assert.deepEqual(values("time set "), ["day", "night", "noon", "midnight"]);
  assert.deepEqual(values("time query "), ["daytime", "gametime", "day"]);
});

test("offers players and selectors for a player argument", () => {
  const vals = values("kill ");
  assert.ok(vals.includes("@a"));
  assert.ok(vals.includes("Alice"));
});

test("an @ token offers selectors and players on any command", () => {
  const vals = values("essentials:home @");
  assert.ok(vals.includes("@a"));
  assert.ok(vals.includes("Alice"));
});

test("ranks an exact-prefix player ahead of a substring match", () => {
  const vals = getCompletions("kick No", 7, ctx).items.map((i) => i.value);
  assert.equal(vals[0], "Notch");
});

test("returns nothing for a free-text message slot", () => {
  assert.deepEqual(values("say "), []);
});

test("unknown command yields no argument completions", () => {
  assert.deepEqual(values("frobnicate "), []);
});

test("ghostSuffix returns the remainder of the front-runner", () => {
  assert.equal(ghostSuffix("gamemod", 7, {}), "e");
  assert.equal(ghostSuffix("gamemode creat", 14, ctx), "ive");
});

test("ghostSuffix is empty when nothing or an exact match", () => {
  assert.equal(ghostSuffix("", 0, {}), "");
  assert.equal(ghostSuffix("gamemode", 8, {}), "");
});

test("game rules complete with the names the running version uses", () => {
  const values = (version: string | null) =>
    getCompletions("gamerule keep", 13, { version }).items.map((i) => i.value);
  assert.deepEqual(values("26.4.1"), ["keep_inventory"]);
  assert.deepEqual(values("1.21.10"), ["keepInventory"]);
  assert.deepEqual(values(null), ["keep_inventory"]);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  GAME_RULES,
  gameRuleName,
  getGameRule,
  normalizeGameRuleValue,
  parseGameRuleReply,
  translateGameRuleValue,
} from "./game-rules.js";
import { SERVER_SETTINGS } from "./server-env-spec.js";

test("every rule has a unique id and names in the right style", () => {
  assert.equal(new Set(GAME_RULES.map((r) => r.id)).size, GAME_RULES.length);
  for (const r of GAME_RULES) {
    assert.ok(r.name || r.legacyName, r.id);
    if (r.name) assert.match(r.name, /^[a-z_]+$/);
    if (r.legacyName) assert.match(r.legacyName, /^[a-zA-Z]+$/);
  }
});

test("settings that became game rules point at a rule Beacon can change", () => {
  const moved = SERVER_SETTINGS.filter((s) => s.gameRule);
  assert.ok(moved.length > 0);
  for (const s of moved) assert.ok(getGameRule(s.gameRule!), s.envKey);
});

test("inverted legacy rules flip, and only on legacy servers", () => {
  const raids = getGameRule("raids")!;
  assert.equal(gameRuleName(raids, "legacy"), "disableRaids");
  assert.equal(translateGameRuleValue(raids, "legacy", "true"), "false");
  assert.equal(translateGameRuleValue(raids, "current", "true"), "true");
});

test("normalizeGameRuleValue accepts only what the rule can hold", () => {
  const pvp = getGameRule("pvp")!;
  assert.equal(normalizeGameRuleValue(pvp, " TRUE "), "true");
  assert.equal(normalizeGameRuleValue(pvp, "1"), null);
  assert.equal(normalizeGameRuleValue(pvp, "true\nop someone"), null);
  const fire = getGameRule("fire_spread_radius_around_player")!;
  assert.equal(normalizeGameRuleValue(fire, "-1"), "-1");
  assert.equal(normalizeGameRuleValue(fire, "-2"), null);
  assert.equal(normalizeGameRuleValue(getGameRule("random_tick_speed")!, "03"), "3");
});

test("parseGameRuleReply reads query and set replies and rejects errors", () => {
  assert.equal(parseGameRuleReply("Gamerule pvp is currently set to: true"), "true");
  assert.equal(parseGameRuleReply("§7Gamerule minecraft:random_tick_speed is now set to: 3"), "3");
  assert.equal(parseGameRuleReply("Incorrect argument for command\n...rule keepInventory<--[HERE]"), null);
});

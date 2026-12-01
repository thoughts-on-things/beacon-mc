import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseHelpCommands,
  parseHelpPageCount,
  harvestServerCommands,
  _resetHarvestCacheForTests,
} from "./console-catalog-source.js";

test("parseHelpCommands extracts the leading command of each /line", () => {
  const reply = ["/ban <targets> [<reason>]", "/give <targets> <item>", "noise"].join("\n");
  assert.deepEqual(parseHelpCommands(reply).sort(), ["ban", "give"]);
});

test("parseHelpCommands yields both the namespaced and bare name", () => {
  const names = parseHelpCommands("/essentials:home [home]");
  assert.ok(names.includes("essentials:home"));
  assert.ok(names.includes("home"));
});

test("parseHelpCommands ignores lines that don't start with a slash", () => {
  assert.deepEqual(parseHelpCommands("--- Showing help page 1 of 9 ---\nUse /help [n]"), []);
});

test("parseHelpPageCount reads a Bukkit-style header, else 1", () => {
  assert.equal(parseHelpPageCount("--- Showing help page 1 of 7 ---"), 7);
  assert.equal(parseHelpPageCount("/ban <t>"), 1);
});

test("harvestServerCommands walks pages and merges, then caches", async () => {
  _resetHarvestCacheForTests();
  const calls: string[] = [];
  const exec = async (cmd: string) => {
    calls.push(cmd);
    if (cmd === "help") return "page 1 of 2\n/ban <t>\n/give <t>";
    if (cmd === "help 2") return "page 2 of 2\n/tp <t>\n/spawn";
    throw new Error(`unexpected ${cmd}`);
  };

  const first = await harvestServerCommands(exec, () => 1000);
  assert.equal(first.available, true);
  assert.equal(first.queried, true, "a fresh harvest reports it queried the server");
  assert.deepEqual(first.commands, ["ban", "give", "spawn", "tp"]);
  assert.deepEqual(calls, ["help", "help 2"]);

  // Within TTL: served from cache, no new RCON calls.
  const second = await harvestServerCommands(exec, () => 2000);
  assert.deepEqual(second.commands, first.commands);
  assert.equal(second.queried, false, "a cached harvest did not touch the server");
  assert.deepEqual(calls, ["help", "help 2"]);
});

test("harvestServerCommands degrades when RCON is unavailable", async () => {
  _resetHarvestCacheForTests();
  const exec = async () => {
    throw new Error("ECONNREFUSED");
  };
  const res = await harvestServerCommands(exec, () => 1000);
  assert.equal(res.available, false);
  assert.deepEqual(res.commands, []);
  assert.equal(res.at, null);
});

test("harvestServerCommands serves a stale cache when RCON drops", async () => {
  _resetHarvestCacheForTests();
  let online = true;
  const exec = async (cmd: string) => {
    if (!online) throw new Error("ECONNREFUSED");
    if (cmd === "help") return "/ban <t>";
    throw new Error(`unexpected ${cmd}`);
  };
  const ok = await harvestServerCommands(exec, () => 1000);
  assert.deepEqual(ok.commands, ["ban"]);

  online = false;
  // Past the TTL so it retries, fails, and falls back to the cached commands.
  const stale = await harvestServerCommands(exec, () => 1000 + 10 * 60_000);
  assert.equal(stale.available, false);
  assert.deepEqual(stale.commands, ["ban"]);
});

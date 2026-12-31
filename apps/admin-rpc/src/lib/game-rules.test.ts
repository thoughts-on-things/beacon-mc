import assert from "node:assert/strict";
import { test } from "node:test";

import { getGameRule } from "@beacon/shared/game-rules";

import { readGameRules, writeGameRule } from "./game-rules.js";

// A server that knows exactly `rules`, like the vanilla command does.
function fakeServer(rules: Record<string, string>) {
  const calls: string[] = [];
  const run = async (cmd: string): Promise<string> => {
    calls.push(cmd);
    const m = /^(?:execute in \S+ run )?gamerule (\S+)(?: (\S+))?$/.exec(cmd);
    const name = m?.[1] ?? "";
    if (!(name in rules)) return "Incorrect argument for command";
    if (m?.[2] === undefined) return `Gamerule ${name} is currently set to: ${rules[name]}`;
    rules[name] = m[2];
    return `Gamerule ${name} is now set to: ${m[2]}`;
  };
  return { run, calls, rules };
}

test("reads only the rules the server knows, under its own names", async () => {
  const current = fakeServer({ keep_inventory: "true", raids: "true", random_tick_speed: "3" });
  assert.deepEqual(
    (await readGameRules(current.run)).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "keep_inventory", value: "true" },
      { id: "raids", value: "true" },
      { id: "random_tick_speed", value: "3" },
    ],
  );
});

test("reads legacy servers, flipping inverted rules", async () => {
  const legacy = fakeServer({ keepInventory: "false", disableRaids: "true", doFireTick: "true" });
  const rules = Object.fromEntries((await readGameRules(legacy.run)).map((r) => [r.id, r.value]));
  assert.deepEqual(rules, { keep_inventory: "false", raids: "false", doFireTick: "true" });

  assert.equal(
    await writeGameRule(legacy.run, getGameRule("raids")!, "true", { perDimension: false }),
    "true",
  );
  assert.equal(legacy.rules.disableRaids, "false");
});

test("repeats the change per dimension on Paper-family servers", async () => {
  const server = fakeServer({ keep_inventory: "false", pvp: "true" });
  await writeGameRule(server.run, getGameRule("pvp")!, "false", { perDimension: true });
  assert.deepEqual(server.calls.slice(1), [
    "gamerule pvp false",
    "execute in minecraft:the_nether run gamerule pvp false",
    "execute in minecraft:the_end run gamerule pvp false",
  ]);
});

test("rejects bad values before touching the server, and surfaces refusals", async () => {
  const server = fakeServer({ keep_inventory: "false" });
  const write = (id: string, value: string) =>
    writeGameRule(server.run, getGameRule(id)!, value, { perDimension: false });
  await assert.rejects(write("keep_inventory", "true\nop Steve"), /valid value/);
  assert.equal(server.calls.length, 0);
  await assert.rejects(write("pvp", "false"), /refused/);
  await assert.rejects(write("doFireTick", "false"), /no "Fire spread"/);
});

test("says so when the server doesn't answer", async () => {
  await assert.rejects(readGameRules(async () => ""), /didn't answer/);
});

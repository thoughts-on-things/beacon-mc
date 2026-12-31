import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collectEntityLoad,
  ensureEntityObjective,
  parseScore,
} from "./entity-load.js";

test("ensureEntityObjective silences admin-command echo before touching the scoreboard", async () => {
  // The mutating scoreboard commands the counter runs every ~30s otherwise spam
  // every online op with `[Rcon: …]` chat. Disabling the rule must come first so
  // even the objective-add doesn't echo.
  const run = async (knownRule: string) => {
    const calls: string[] = [];
    await ensureEntityObjective(async (cmd) => {
      calls.push(cmd);
      return cmd.includes(knownRule)
        ? `Gamerule ${knownRule} is now set to: false`
        : "Incorrect argument for command";
    });
    return calls;
  };
  const current = await run("log_admin_commands");
  assert.equal(current[0], "gamerule log_admin_commands false");
  assert.ok(current[1]?.startsWith("scoreboard objectives add"));
  // Minecraft before 1.21.11 only knows the old name.
  const legacy = await run("logAdminCommands");
  assert.equal(legacy[1], "gamerule logAdminCommands false");
  assert.ok(legacy[2]?.startsWith("scoreboard objectives add"));
});

test("parseScore reads the count from a scoreboard get reply", () => {
  assert.equal(parseScore("[#beacon] has 42 [beacon_perf]"), 42);
  assert.equal(parseScore("§a[#beacon] has 0 [beacon_perf]"), 0);
  assert.equal(parseScore("nonsense"), null);
});

// A fake server: `execute in <dim> store result … if entity <selector>` sets a
// held value keyed by (dimension, selector); `scoreboard players get` echoes
// it. `unparseable` dims return garbage so we can exercise the skip path.
function fakeServer(
  counts: Record<string, number>,
  unparseable: Set<string> = new Set(),
) {
  let curDim = "";
  let curSel: "entities" | "items" = "entities";
  let held = 0;
  return async (cmd: string): Promise<string> => {
    if (cmd.startsWith("scoreboard players set")) {
      held = 0;
      return "ok";
    }
    if (cmd.startsWith("execute in")) {
      curDim = cmd.match(/execute in (\S+)/)?.[1] ?? "";
      curSel = cmd.includes("type=minecraft:item") ? "items" : "entities";
      held = counts[`${curDim}:${curSel}`] ?? 0;
      return "ok";
    }
    if (cmd.startsWith("scoreboard players get")) {
      if (unparseable.has(curDim)) return "no score here";
      return `[#beacon] has ${held} [beacon_perf]`;
    }
    return "";
  };
}

test("collectEntityLoad sums entities + items across dimensions", async () => {
  const exec = fakeServer({
    "minecraft:overworld:entities": 100,
    "minecraft:overworld:items": 30,
    "minecraft:the_nether:entities": 40,
    "minecraft:the_nether:items": 5,
    "minecraft:the_end:entities": 10,
    "minecraft:the_end:items": 0,
  });
  const snap = await collectEntityLoad(exec, 1234);
  assert.ok(snap);
  assert.equal(snap.at, 1234);
  assert.equal(snap.entitiesTotal, 150);
  assert.equal(snap.itemsTotal, 35);
  assert.equal(snap.byDimension.length, 3);
  assert.equal(snap.chunksLoaded, null);
  const ow = snap.byDimension.find((d) => d.dimension === "minecraft:overworld");
  assert.deepEqual(ow, {
    dimension: "minecraft:overworld",
    entities: 100,
    items: 30,
  });
});

test("collectEntityLoad skips a dimension that doesn't answer", async () => {
  const exec = fakeServer(
    {
      "minecraft:the_nether:entities": 7,
      "minecraft:the_nether:items": 2,
      "minecraft:the_end:entities": 3,
      "minecraft:the_end:items": 1,
    },
    new Set(["minecraft:overworld"]), // overworld returns unparseable counts
  );
  const snap = await collectEntityLoad(exec, 0);
  assert.ok(snap);
  assert.equal(snap.byDimension.length, 2); // overworld dropped
  assert.equal(snap.entitiesTotal, 10);
  assert.equal(snap.itemsTotal, 3);
});

test("collectEntityLoad returns null when no dimension answers", async () => {
  const exec = fakeServer(
    {},
    new Set(["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"]),
  );
  assert.equal(await collectEntityLoad(exec, 0), null);
});

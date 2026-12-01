import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseNbtNumber,
  parseNbtString,
  readPlayerVitals,
} from "./player-vitals.js";

test("parseNbtNumber reads a float Health value, dropping the f suffix", () => {
  assert.equal(parseNbtNumber("Steve has the following entity data: 19.0f"), 19);
});

test("parseNbtNumber reads an integer value", () => {
  assert.equal(parseNbtNumber("Steve has the following entity data: 17"), 17);
});

test("parseNbtNumber returns null when the query found no entity", () => {
  assert.equal(parseNbtNumber("No entity was found"), null);
});

test("parseNbtNumber returns null for an empty reply", () => {
  assert.equal(parseNbtNumber(""), null);
});

test("parseNbtString unwraps a quoted dimension id", () => {
  assert.equal(
    parseNbtString(
      'Steve has the following entity data: "minecraft:overworld"',
    ),
    "minecraft:overworld",
  );
});

test("parseNbtString returns null for a failed query", () => {
  assert.equal(parseNbtString("Found no elements matching the path"), null);
});

test("readPlayerVitals assembles vitals from the five path queries", async () => {
  const replies: Record<string, string> = {
    "data get entity Steve Health":
      "Steve has the following entity data: 16.0f",
    "data get entity Steve foodLevel":
      "Steve has the following entity data: 18",
    "data get entity Steve XpLevel": "Steve has the following entity data: 30",
    "data get entity Steve XpP":
      "Steve has the following entity data: 0.42f",
    "data get entity Steve Dimension":
      'Steve has the following entity data: "minecraft:the_nether"',
  };
  const vitals = await readPlayerVitals("Steve", (cmd) =>
    Promise.resolve(replies[cmd] ?? ""),
  );
  assert.deepEqual(vitals, {
    health: 16,
    food: 18,
    xpLevel: 30,
    xpProgress: 0.42,
    dimension: "the_nether",
  });
});

test("readPlayerVitals clamps an out-of-range XpP reading to 0–1", async () => {
  const reply = (cmd: string) =>
    Promise.resolve(
      cmd.endsWith("XpP")
        ? "Steve has the following entity data: 1.5f"
        : cmd.endsWith("Dimension")
          ? 'Steve has the following entity data: "minecraft:overworld"'
          : "Steve has the following entity data: 12",
    );
  const vitals = await readPlayerVitals("Steve", reply);
  assert.equal(vitals?.xpProgress, 1);
});

test("readPlayerVitals returns null when any single field cannot be read", async () => {
  const vitals = await readPlayerVitals("Steve", (cmd) =>
    Promise.resolve(
      cmd.endsWith("XpP")
        ? "Found no elements matching the path"
        : "Steve has the following entity data: 20.0f",
    ),
  );
  assert.equal(vitals, null);
});

test("readPlayerVitals returns null when Health cannot be read", async () => {
  const vitals = await readPlayerVitals("Ghost", () =>
    Promise.resolve("No entity was found"),
  );
  assert.equal(vitals, null);
});

test("readPlayerVitals returns null when an RCON call throws", async () => {
  const vitals = await readPlayerVitals("Steve", () => {
    throw new Error("RCON unavailable");
  });
  assert.equal(vitals, null);
});

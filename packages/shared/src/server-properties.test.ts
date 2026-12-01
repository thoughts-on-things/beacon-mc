import { test } from "node:test";
import assert from "node:assert/strict";

import {
  applyPropertiesReset,
  computePropertiesDrift,
  computePropertiesReset,
  ledgerFromDeclaredEnv,
  parseServerProperties,
  propertyForEnvKey,
} from "./server-properties.js";

const FILE = [
  "#Minecraft server properties",
  "#Wed Jun 10 12:00:00 UTC 2026",
  "difficulty=hard",
  "motd=Welcome to Beacon",
  "level-type=minecraft\\:flat",
  "pvp=true",
  "max-players=20",
  "view-distance=12",
].join("\n");

test("parseServerProperties reads values and unescapes colons", () => {
  const map = parseServerProperties(FILE);
  assert.equal(map.get("difficulty"), "hard");
  assert.equal(map.get("level-type"), "minecraft:flat");
  assert.equal(map.get("max-players"), "20");
  // Comments don't become keys.
  assert.equal(map.has("#Minecraft server properties"), false);
});

test("ledgerFromDeclaredEnv maps declared env keys to their properties", () => {
  const ledger = ledgerFromDeclaredEnv({
    DIFFICULTY: "hard",
    VIEW_DISTANCE: "12",
    MEMORY: "8G", // JVM knob: no property
    TYPE: "PAPER", // dedicated flow: no property
    MOTD: "", // empty = not declared
  });
  assert.deepEqual(ledger, ["difficulty", "view-distance"]);
  assert.equal(propertyForEnvKey("DIFFICULTY"), "difficulty");
  assert.equal(propertyForEnvKey("MEMORY"), null);
});

test("computePropertiesReset targets only keys that left the declared set", () => {
  const resets = computePropertiesReset(
    ["difficulty", "view-distance", "motd"],
    { DIFFICULTY: "hard" }, // view-distance + motd no longer declared
  );
  assert.deepEqual(
    resets.map((r) => r.property),
    ["motd", "view-distance"],
  );
  // Vanilla defaults come from the catalog; booleans fold to lowercase.
  const view = resets.find((r) => r.property === "view-distance");
  assert.equal(view?.resetTo, "10");
});

test("applyPropertiesReset rewrites matching lines in place", () => {
  const resets = computePropertiesReset(["view-distance", "pvp"], {});
  const next = applyPropertiesReset(FILE, resets);
  assert.ok(next);
  const map = parseServerProperties(next!);
  assert.equal(map.get("view-distance"), "10");
  // pvp default is TRUE → file already true → unchanged value, but the
  // overall write happened because view-distance changed.
  assert.equal(map.get("pvp"), "true");
  // Untouched lines survive verbatim.
  assert.equal(map.get("motd"), "Welcome to Beacon");
  assert.ok(next!.startsWith("#Minecraft server properties"));
});

test("applyPropertiesReset returns null when nothing would change", () => {
  // pvp's default (true) already matches the file.
  const next = applyPropertiesReset(
    FILE,
    computePropertiesReset(["pvp"], {}),
  );
  assert.equal(next, null);
});

test("computePropertiesDrift flags file values that disagree with declared env", () => {
  const drift = computePropertiesDrift(FILE, {
    DIFFICULTY: "easy", // file says hard
    MAX_PLAYERS: "20", // matches
    PVP: "TRUE", // matches after case fold
    MEMORY: "8G", // no property mapping: ignored
    SIMULATION_DISTANCE: "10", // property absent from file: ignored
  });
  assert.deepEqual(drift, [
    {
      envKey: "DIFFICULTY",
      property: "difficulty",
      declared: "easy",
      file: "hard",
    },
  ]);
});

test("parseServerProperties unescapes unicode and control escapes", () => {
  // Java's Properties.store writes every non-ASCII char as \uXXXX — a MOTD
  // with § color codes is the common case. Without unescaping, the value
  // reads as permanent drift no apply can clear.
  const parsed = parseServerProperties(
    [
      "motd=W\\u00eblcome \\u00a7aFriends",
      "level-type=minecraft\\:flat",
      "generator-settings={\"layers\"\\: 1}",
    ].join("\n"),
  );
  assert.equal(parsed.get("motd"), "Wëlcome §aFriends");
  assert.equal(parsed.get("level-type"), "minecraft:flat");
  assert.equal(parsed.get("generator-settings"), '{"layers": 1}');
});

test("parseServerProperties unescapes backslash sequences in one pass", () => {
  // A literal `\\:` (escaped backslash, then a bare colon) must yield `\:`,
  // not collapse to `:` the way chained replaces would.
  const parsed = parseServerProperties("key=a\\\\:b\ntabbed=a\\tb");
  assert.equal(parsed.get("key"), "a\\:b");
  assert.equal(parsed.get("tabbed"), "a\tb");
});

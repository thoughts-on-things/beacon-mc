import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseEnumValue,
  parseIntValue,
  parsePlayerValue,
  parseWordValue,
  tokenizeArgs,
} from "./game-commands/args.js";

test("tokenizeArgs splits on whitespace and honours quotes", () => {
  assert.deepEqual(tokenizeArgs("a b c"), ["a", "b", "c"]);
  assert.deepEqual(tokenizeArgs("  a   b "), ["a", "b"]);
  assert.deepEqual(tokenizeArgs('"two words" tail'), ["two words", "tail"]);
  assert.deepEqual(tokenizeArgs(""), []);
});

test("parseWordValue accepts resource-id charset, rejects RCON metacharacters", () => {
  assert.equal(parseWordValue("minecraft:diamond", "item").ok, true);
  assert.equal(parseWordValue("a-b.c_1", "item").ok, true);
  // A space, semicolon, quote, or section sign must never pass — these are the
  // characters that would let player input break out of a single RCON token.
  assert.equal(parseWordValue("a b", "item").ok, false);
  assert.equal(parseWordValue("rm;op", "item").ok, false);
  assert.equal(parseWordValue('a"b', "item").ok, false);
  assert.equal(parseWordValue("a§b", "item").ok, false);
});

test("parsePlayerValue enforces the Minecraft username shape", () => {
  assert.equal(parsePlayerValue("Steve", "player").ok, true);
  assert.equal(parsePlayerValue("ab", "player").ok, false); // too short
  assert.equal(parsePlayerValue("Steve Alex", "player").ok, false);
  assert.equal(parsePlayerValue("Bad;stop", "player").ok, false);
});

test("parsePlayerValue accepts Floodgate-prefixed Bedrock names", () => {
  assert.equal(parsePlayerValue(".Steve", "player").ok, true);
  assert.equal(parsePlayerValue(".", "player").ok, false);
  assert.equal(parsePlayerValue("..Steve", "player").ok, false);
  assert.equal(parsePlayerValue(".Steve;stop", "player").ok, false);
});

test("parseEnumValue requires membership", () => {
  assert.equal(parseEnumValue("hub", ["hub", "market"], "dest").ok, true);
  assert.equal(parseEnumValue("end", ["hub", "market"], "dest").ok, false);
});

test("parseIntValue validates integers and bounds", () => {
  assert.deepEqual(parseIntValue("5", {}, "count"), { ok: true, value: "5" });
  assert.deepEqual(parseIntValue("-3", {}, "count"), { ok: true, value: "-3" });
  assert.equal(parseIntValue("1.5", {}, "count").ok, false);
  assert.equal(parseIntValue("x", {}, "count").ok, false);
  assert.equal(parseIntValue("2", { min: 3 }, "count").ok, false);
  assert.equal(parseIntValue("9", { max: 8 }, "count").ok, false);
  assert.equal(parseIntValue("5", { min: 1, max: 9 }, "count").ok, true);
});

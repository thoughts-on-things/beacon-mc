import assert from "node:assert/strict";
import { test } from "node:test";
import { closestName, levenshtein } from "./game-commands/suggest.js";

test("levenshtein computes edit distance", () => {
  assert.equal(levenshtein("wp", "wp"), 0);
  assert.equal(levenshtein("wpp", "wp"), 1);
  assert.equal(levenshtein("", "abc"), 3);
  assert.equal(levenshtein("kitten", "sitting"), 3);
});

test("closestName returns the nearest candidate within range", () => {
  assert.equal(closestName("wpp", ["wp", "waypoint", "help"]), "wp");
  assert.equal(closestName("halp", ["help", "wp"]), "help");
});

test("closestName returns null when nothing is close enough", () => {
  assert.equal(closestName("zzzzzz", ["wp", "help"]), null);
});

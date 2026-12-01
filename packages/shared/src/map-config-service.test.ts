import assert from "node:assert/strict";
import test from "node:test";

import {
  clampVantageMemory,
  coerceMapLivePlayers,
  coerceNetherCeiling,
  coerceVantagePrebake,
} from "./map-config-service.js";
import {
  coerceVantageVersion,
  parseVantageVersion,
  vantageSupports,
} from "./vantage-version.js";

test("Vantage version preferences preserve latest and normalize release tags", () => {
  assert.equal(coerceVantageVersion("latest"), "latest");
  assert.equal(coerceVantageVersion(" v0.4.0 "), "0.4.0");
  assert.equal(coerceVantageVersion("0.3.0"), "0.3.0");
});

test("missing or malformed Vantage versions fall back to the environment", () => {
  assert.equal(coerceVantageVersion(undefined), null);
  assert.equal(coerceVantageVersion(""), null);
  assert.equal(coerceVantageVersion("next"), null);
  assert.equal(coerceVantageVersion("0.4"), null);
});

test("live players default on and survive a stored boolean either way", () => {
  assert.equal(coerceMapLivePlayers(undefined), true);
  assert.equal(coerceMapLivePlayers(false), false);
  assert.equal(coerceMapLivePlayers("false"), false);
  assert.equal(coerceMapLivePlayers("true"), true);
});

test("live renderer resource defaults are bounded and configurable", () => {
  assert.equal(clampVantageMemory(undefined), 512);
  assert.equal(clampVantageMemory(64), 64);
  assert.equal(clampVantageMemory(16), 64);
  assert.equal(clampVantageMemory(99_999), 8192);
  assert.equal(clampVantageMemory("1024"), 1024);
  assert.equal(coerceVantagePrebake(undefined), true);
  assert.equal(coerceVantagePrebake(false), false);
  assert.equal(coerceVantagePrebake("false"), false);
});

test("the nether ceiling accepts a cut, the lid, or clamps junk", () => {
  assert.equal(coerceNetherCeiling(104), 104);
  assert.equal(coerceNetherCeiling(0), 0);
  // "keep" is the full sealed column, which the CLI spells as a word.
  assert.equal(coerceNetherCeiling("keep"), null);
  assert.equal(coerceNetherCeiling(null), null);
  assert.equal(coerceNetherCeiling(9999), 255);
  assert.equal(coerceNetherCeiling(-5), 0);
  assert.equal(coerceNetherCeiling("nonsense"), 104);
});

test("feature gates read the installed Vantage, not the requested one", () => {
  assert.equal(vantageSupports("0.5.0", "memoryBudget"), true);
  assert.equal(vantageSupports("0.4.9", "memoryBudget"), false);
  assert.equal(vantageSupports("0.10.0", "prebake"), true);
  assert.equal(vantageSupports("0.9.1", "prebake"), false);
  // `--lod` landed three releases after `--prebake`; conflating the two
  // hands an unknown flag to every 0.10–0.12 sidecar.
  assert.equal(vantageSupports("0.13.0", "lodToggle"), true);
  assert.equal(vantageSupports("0.12.0", "lodToggle"), false);
  assert.equal(vantageSupports("0.13.0", "livePlayers"), true);
  assert.equal(vantageSupports("0.12.9", "livePlayers"), false);
  assert.equal(vantageSupports("0.11.0", "dimensions"), true);
  assert.equal(vantageSupports("0.10.4", "dimensions"), false);
  assert.equal(vantageSupports("1.0.0", "livePlayers"), true);
  // A build Beacon can't name is assumed current: admin-rpc follows up with a
  // `--help` probe, and the panel must not warn about a version it can't read.
  assert.equal(vantageSupports("unknown", "livePlayers"), true);
  assert.equal(vantageSupports("latest", "dimensions"), true);
});

test("version parsing tolerates a v prefix and release suffixes", () => {
  assert.deepEqual(parseVantageVersion("v0.13.0"), [0, 13, 0]);
  assert.deepEqual(parseVantageVersion("0.13.1-rc.2"), [0, 13, 1]);
  assert.equal(parseVantageVersion("unknown"), null);
  assert.equal(parseVantageVersion("0.13"), null);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  coerceMapDimensionMode,
  mapDimensionByKey,
  mapDimensionBySlug,
  MAP_DIMENSIONS,
  servedMapDimensions,
} from "./map-dimensions.js";

test("every dimension carries the three names its layers use", () => {
  // The render directory, the `--dimension` value, and the resource id a
  // player roster reports are all different spellings of the same thing;
  // getting one wrong routes an artifact to the wrong sidecar.
  assert.deepEqual(
    MAP_DIMENSIONS.map((d) => [d.slug, d.cli, d.id, d.prefix]),
    [
      ["overworld", "overworld", "minecraft:overworld", ""],
      ["the_nether", "nether", "minecraft:the_nether", "the_nether/"],
      ["the_end", "end", "minecraft:the_end", "the_end/"],
    ],
  );
});

test("lookups accept either vocabulary", () => {
  assert.equal(mapDimensionBySlug("the_nether")?.cli, "nether");
  assert.equal(mapDimensionByKey("nether")?.slug, "the_nether");
  assert.equal(mapDimensionBySlug("nether"), undefined);
  assert.equal(mapDimensionBySlug("../etc/passwd"), undefined);
});

test("servedMapDimensions narrows the operator's choice to what is on disk", () => {
  assert.deepEqual(
    servedMapDimensions("all", ["overworld", "nether", "end"]).map((d) => d.slug),
    ["overworld", "the_nether", "the_end"],
  );
  // A save that has never seen the End offers no End.
  assert.deepEqual(
    servedMapDimensions("all", ["overworld", "nether"]).map((d) => d.slug),
    ["overworld", "the_nether"],
  );
  assert.deepEqual(
    servedMapDimensions("overworld", ["overworld", "nether", "end"]).map(
      (d) => d.slug,
    ),
    ["overworld"],
  );
});

test("servedMapDimensions always keeps an overworld and Vantage's order", () => {
  // A world without an overworld isn't a world, and the list feeds both the
  // port allocation and the world index — neither may be empty or reordered.
  assert.deepEqual(
    servedMapDimensions("all", []).map((d) => d.slug),
    ["overworld"],
  );
  assert.deepEqual(
    servedMapDimensions("all", ["end", "nether"]).map((d) => d.slug),
    ["overworld", "the_nether", "the_end"],
  );
});

test("coerceMapDimensionMode falls back to every dimension", () => {
  assert.equal(coerceMapDimensionMode("overworld"), "overworld");
  assert.equal(coerceMapDimensionMode("all"), "all");
  assert.equal(coerceMapDimensionMode(undefined), "all");
  assert.equal(coerceMapDimensionMode("nether"), "all");
});

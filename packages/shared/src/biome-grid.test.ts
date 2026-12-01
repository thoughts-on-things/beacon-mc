import { test } from "node:test";
import assert from "node:assert/strict";

import {
  biomeCellCounts,
  biomeIdAtWorld,
  biomeIndexAtWorld,
  biomeOutline,
  NO_BIOME,
  type BiomeGrid,
} from "./biome-grid.js";

// 2×2 grid of 16-block cells with origin at cell (0,0):
//   (0,0)=plains (0,1)=plains
//   (1,0)=ocean  (1,1)=NO_BIOME
const grid: BiomeGrid = {
  cellSize: 16,
  minCellX: 0,
  minCellZ: 0,
  cols: 2,
  rows: 2,
  palette: ["minecraft:plains", "minecraft:ocean"],
  cells: [0, 1, 0, NO_BIOME], // row-major: (0,0),(1,0),(0,1),(1,1)
};

test("biomeIndexAtWorld maps world blocks to cells", () => {
  assert.equal(biomeIndexAtWorld(grid, 0, 0), 0); // plains
  assert.equal(biomeIndexAtWorld(grid, 20, 0), 1); // (col1,row0) ocean
  assert.equal(biomeIdAtWorld(grid, 0, 20), "minecraft:plains"); // (col0,row1)
  assert.equal(biomeIdAtWorld(grid, 20, 20), null); // NO_BIOME cell
});

test("biomeIndexAtWorld returns NO_BIOME outside the grid", () => {
  assert.equal(biomeIndexAtWorld(grid, -1, 0), NO_BIOME);
  assert.equal(biomeIndexAtWorld(grid, 999, 0), NO_BIOME);
});

test("negative world coordinates floor toward the correct cell", () => {
  const shifted: BiomeGrid = { ...grid, minCellX: -1, minCellZ: -1 };
  // world -16..-1 → cell -1 → local col 0
  assert.equal(biomeIndexAtWorld(shifted, -16, -16), 0);
  assert.equal(biomeIndexAtWorld(shifted, -1, -1), 0);
});

test("biomeOutline rings a lone cell with four edges", () => {
  const single: BiomeGrid = { ...grid, cells: [1, NO_BIOME, NO_BIOME, NO_BIOME] };
  assert.equal(biomeOutline(single, 1).length, 4);
});

test("biomeOutline drops the shared edge between two same-biome cells", () => {
  // plains occupies (0,0) and (0,1): 8 cell-sides minus the 2 shared = 6.
  assert.equal(biomeOutline(grid, 0).length, 6);
});

test("biomeCellCounts tallies cells per palette entry", () => {
  assert.deepEqual(biomeCellCounts(grid), [
    { index: 0, id: "minecraft:plains", cells: 2 },
    { index: 1, id: "minecraft:ocean", cells: 1 },
  ]);
});

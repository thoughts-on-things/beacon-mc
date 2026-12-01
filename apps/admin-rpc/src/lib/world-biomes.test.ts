import { test } from "node:test";
import assert from "node:assert/strict";

import { readNbt, writeNbt, type NbtCompound } from "./mc-nbt.js";
import {
  bitsForPalette,
  heightmapBits,
  heightmapBitsFromLength,
  surfaceBiomesForChunk,
  unpackPaletted,
} from "./world-biomes.js";

// Post-1.16 packer (entries never straddle a long); the inverse of
// unpackPaletted, used to build fixtures and exercise the round-trip.
function packBits(values: readonly number[], bits: number): bigint[] {
  if (bits <= 0) return [];
  const perLong = Math.floor(64 / bits);
  const longs = Math.ceil(values.length / perLong);
  const out = new Array<bigint>(longs).fill(0n);
  const mask = (1n << BigInt(bits)) - 1n;
  values.forEach((v, i) => {
    const li = Math.floor(i / perLong);
    const shift = BigInt((i % perLong) * bits);
    out[li] = (out[li] ?? 0n) | ((BigInt(v) & mask) << shift);
  });
  return out.map((v) => BigInt.asIntN(64, v));
}

test("unpackPaletted decodes a hand-computed 4-bit long", () => {
  // Each nibble holds its own index: 0,1,2,...,15 low-bits-first.
  assert.deepEqual(
    unpackPaletted([0xfedcba9876543210n], 4, 16),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  );
});

test("unpackPaletted inverts packBits across long boundaries", () => {
  for (const bits of [1, 5, 6]) {
    const values = Array.from({ length: 40 }, (_, i) => i % (1 << bits));
    assert.deepEqual(unpackPaletted(packBits(values, bits), bits, values.length), values);
  }
});

test("bitsForPalette uses ceil(log2) with no minimum below 1", () => {
  assert.equal(bitsForPalette(1), 0); // single-entry palette stores no data
  assert.deepEqual(
    [2, 3, 4, 5, 16, 17].map(bitsForPalette),
    [1, 2, 2, 3, 4, 5],
  );
});

test("heightmapBits scales with build height", () => {
  assert.equal(heightmapBits(1), 5); // 16-high → 0..16 → 5 bits
  assert.equal(heightmapBits(24), 9); // 384-high overworld → 9 bits
});

test("heightmapBitsFromLength recovers the packed bit width", () => {
  assert.equal(heightmapBitsFromLength(256, 37), 9); // -64..319 overworld
  assert.equal(heightmapBitsFromLength(256, 32), 8);
  assert.equal(heightmapBitsFromLength(256, 22), 5);
  assert.equal(heightmapBitsFromLength(256, 999), null);
});

// Builds a one-section chunk whose surface sits at y=15, with a biome grid
// and a flat WORLD_SURFACE heightmap, then round-trips it through NBT.
function fixtureChunk(opts: {
  palette: string[];
  cells?: number[]; // 64 biome-cell palette indices (omitted → single palette)
  heightmap?: boolean;
}): NbtCompound {
  const biomes: NbtCompound = { palette: opts.palette };
  if (opts.cells) {
    biomes.data = packBits(opts.cells, bitsForPalette(opts.palette.length));
  }
  const root: NbtCompound = { sections: [{ Y: 0, biomes }] };
  if (opts.heightmap !== false) {
    root.Heightmaps = { WORLD_SURFACE: packBits(new Array(256).fill(16), heightmapBits(1)) };
  }
  return readNbt(writeNbt(root));
}

test("surfaceBiomesForChunk reads the biome at the surface cell", () => {
  const cells = new Array<number>(64).fill(0); // 0 = ocean
  cells[3 * 16 + 0 * 4 + 0] = 1; // cellY3, (bx0,bz0) → plains
  cells[3 * 16 + 1 * 4 + 1] = 1; // cellY3, (bx1,bz1) → plains

  const samples = surfaceBiomesForChunk(
    fixtureChunk({ palette: ["minecraft:ocean", "minecraft:plains"], cells }),
  );

  assert.equal(samples.length, 16); // 4×4 columns
  const byCol = new Map(samples.map((s) => [`${s.bx},${s.bz}`, s.biome]));
  assert.equal(byCol.get("0,0"), "minecraft:plains");
  assert.equal(byCol.get("4,4"), "minecraft:plains");
  assert.equal(byCol.get("0,4"), "minecraft:ocean");
});

test("surfaceBiomesForChunk handles a single-entry palette (no data array)", () => {
  const samples = surfaceBiomesForChunk(fixtureChunk({ palette: ["minecraft:plains"] }));
  assert.equal(samples.length, 16);
  assert.ok(samples.every((s) => s.biome === "minecraft:plains"));
});

test("surfaceBiomesForChunk falls back to the top section without a heightmap", () => {
  const samples = surfaceBiomesForChunk(
    fixtureChunk({ palette: ["minecraft:plains"], heightmap: false }),
  );
  assert.equal(samples.length, 16);
  assert.ok(samples.every((s) => s.biome === "minecraft:plains"));
});

test("surfaceBiomesForChunk returns nothing for a sectionless chunk", () => {
  assert.deepEqual(surfaceBiomesForChunk({}), []);
});

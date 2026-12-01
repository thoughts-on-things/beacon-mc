import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import {
  buildBiomeGrid,
  pickDownsampleFactor,
  type RegionCache,
} from "./world-biome-grid.js";
import { writeNbt, type NbtCompound } from "./mc-nbt.js";

const SECTOR = 4096;

// A chunk that is uniformly one biome (single-entry palette → every column
// samples that biome; no heightmap needed, the extractor falls back to the
// top section).
function uniformChunk(biome: string): NbtCompound {
  return { sections: [{ Y: 0, biomes: { palette: [biome] } }] };
}

// Lays out chunks into a region buffer at slot = localZ*32 + localX.
function regionBuffer(chunks: Array<{ localX: number; localZ: number; root: NbtCompound }>): Buffer {
  const buf = Buffer.alloc(SECTOR * (2 + chunks.length));
  chunks.forEach(({ localX, localZ, root }, i) => {
    const sectorOffset = 2 + i;
    const slot = localZ * 32 + localX;
    buf.writeUInt32BE((sectorOffset << 8) | 1, slot * 4);
    const payload = deflateSync(writeNbt(root));
    const start = sectorOffset * SECTOR;
    buf.writeUInt32BE(payload.length + 1, start);
    buf.writeUInt8(2, start + 4);
    payload.copy(buf, start + 5);
  });
  return buf;
}

async function withRegionDir(
  files: Record<string, Buffer>,
  run: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "biome-grid-"));
  try {
    for (const [name, buf] of Object.entries(files)) {
      await writeFile(join(dir, name), buf);
    }
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("buildBiomeGrid lays chunks into a dense grid + palette", async () => {
  await withRegionDir(
    {
      "r.0.0.mca": regionBuffer([
        { localX: 0, localZ: 0, root: uniformChunk("minecraft:plains") },
        { localX: 1, localZ: 0, root: uniformChunk("minecraft:ocean") },
      ]),
    },
    async (dir) => {
      const { grid } = await buildBiomeGrid(dir);
      assert.ok(grid);
      assert.equal(grid.cellSize, 4); // native biome resolution
      assert.equal(grid.minCellX, 0);
      assert.equal(grid.minCellZ, 0);
      assert.equal(grid.cols, 8); // 2 chunks × 4 cells
      assert.equal(grid.rows, 4);
      assert.deepEqual(grid.palette, ["minecraft:plains", "minecraft:ocean"]);
      // row 0: cols 0-3 are the plains chunk, 4-7 the ocean chunk.
      assert.deepEqual(grid.cells.slice(0, 8), [0, 0, 0, 0, 1, 1, 1, 1]);
    },
  );
});

test("buildBiomeGrid resolves absolute chunk coords across regions", async () => {
  await withRegionDir(
    {
      // last column of region (-1,0): chunk x = -1*32 + 31 = -1
      "r.-1.0.mca": regionBuffer([
        { localX: 31, localZ: 0, root: uniformChunk("minecraft:taiga") },
      ]),
      // first column of region (0,0): chunk x = 0
      "r.0.0.mca": regionBuffer([
        { localX: 0, localZ: 0, root: uniformChunk("minecraft:plains") },
      ]),
    },
    async (dir) => {
      const { grid } = await buildBiomeGrid(dir);
      assert.ok(grid);
      assert.equal(grid.cellSize, 4);
      assert.equal(grid.minCellX, -4); // chunk x -1 → cells -4..-1
      assert.equal(grid.cols, 8); // cell x spans -4..3
      assert.equal(grid.rows, 4);
      const taiga = grid.palette.indexOf("minecraft:taiga");
      const plains = grid.palette.indexOf("minecraft:plains");
      // row 0: cells -4..-1 taiga, 0..3 plains
      assert.deepEqual(grid.cells.slice(0, 8), [
        taiga, taiga, taiga, taiga, plains, plains, plains, plains,
      ]);
    },
  );
});

test("pickDownsampleFactor keeps native res under budget, coarsens over it", () => {
  assert.equal(pickDownsampleFactor(0, 99, 0, 99, 8_000_000), 1); // 100×100, well under
  assert.equal(pickDownsampleFactor(0, 7, 0, 3, 8), 2); // 8×4=32 > 8 → f=2 (4×2=8)
  // 32k×32k native cells (~128k block span) over an 8M budget → ~12× coarsening.
  assert.equal(pickDownsampleFactor(0, 31_999, 0, 31_999, 8_000_000), 12);
});

test("pickDownsampleFactor counts floor-divided buckets on offset bounds", () => {
  // A thin strip offset off the block lattice: each axis straddles boundaries, so
  // ceil(span/f) would undershoot the real bucket count. The chosen factor must
  // keep the *actual* floor-divided grid within budget (ceil math picked f=4 here,
  // whose real output is 1_000_001 cells — over the cap).
  const [minX, maxX, minZ, maxZ, maxCells] = [9, 4_000_008, 9, 10, 1_000_000];
  const f = pickDownsampleFactor(minX, maxX, minZ, maxZ, maxCells);
  const cols = Math.floor(maxX / f) - Math.floor(minX / f) + 1;
  const rows = Math.floor(maxZ / f) - Math.floor(minZ / f) + 1;
  assert.ok(cols * rows <= maxCells, `actual ${cols}×${rows} exceeds ${maxCells}`);
});

test("buildBiomeGrid downsamples to a coarser cellSize when over budget", async () => {
  await withRegionDir(
    {
      "r.0.0.mca": regionBuffer([
        { localX: 0, localZ: 0, root: uniformChunk("minecraft:plains") },
        { localX: 1, localZ: 0, root: uniformChunk("minecraft:ocean") },
      ]),
    },
    async (dir) => {
      // Native grid is 8×4 = 32 cells; a tiny budget of 8 forces factor 2.
      const { grid } = await buildBiomeGrid(dir, undefined, 8);
      assert.ok(grid);
      assert.equal(grid.cellSize, 8); // 4 × factor 2
      assert.equal(grid.minCellX, 0);
      assert.equal(grid.minCellZ, 0);
      assert.equal(grid.cols, 4); // native cols 0-7 → output cols 0-3
      assert.equal(grid.rows, 2); // native rows 0-3 → output rows 0-1
      const plains = grid.palette.indexOf("minecraft:plains");
      const ocean = grid.palette.indexOf("minecraft:ocean");
      // Each output cell merges a 2×2 block of native cells; plains and ocean
      // stay cleanly separated at the chunk boundary.
      assert.deepEqual(grid.cells, [plains, plains, ocean, ocean, plains, plains, ocean, ocean]);
    },
  );
});

test("buildBiomeGrid returns null for an empty or missing region dir", async () => {
  await withRegionDir({}, async (dir) => {
    assert.equal((await buildBiomeGrid(dir)).grid, null);
  });
  assert.equal((await buildBiomeGrid(join(tmpdir(), "does-not-exist-xyz"))).grid, null);
});

test("buildBiomeGrid reuses cached regions when the mtime is unchanged", async () => {
  await withRegionDir(
    {
      "r.0.0.mca": regionBuffer([
        { localX: 0, localZ: 0, root: uniformChunk("minecraft:plains") },
      ]),
    },
    async (dir) => {
      const cache: RegionCache = new Map();
      const first = await buildBiomeGrid(dir, cache);
      assert.equal(first.changed, true); // cold: parsed
      assert.ok(first.grid);

      const second = await buildBiomeGrid(dir, cache);
      assert.equal(second.changed, false); // mtime unchanged → no reparse
      assert.equal(second.grid, null); // and no needless re-assemble
    },
  );
});

// Builds a biome grid for one dimension by reading its region files at the
// game's native biome resolution: one cell per 4×4 blocks (biomes are stored
// per 4×4×4 cell), so borders are accurate rather than chunk-aligned.
//
// Resource discipline (admin-rpc shares a host with the game):
//   - *Incremental* — a region whose `.mca` mtime is unchanged since the last
//     pass is reused from the cache, so a steady-state pass parses only the
//     regions a player just explored.
//   - *Compact* — each cached region is a 128×128 `Int16Array` tile (≈32 KB)
//     plus a local palette, so the whole-world cache stays small even at 4-block
//     resolution.
//   - *Cooperative* — the event loop is yielded between parsed regions so a
//     cold first pass can't stall admin-rpc.
// Reads are best-effort: an unreadable region file is skipped, never thrown.

import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { NO_BIOME, type BiomeGrid } from "@beacon/shared/biome-grid";

import { readRegion } from "./mc-region.js";
import { surfaceBiomesForChunk } from "./world-biomes.js";

const NATIVE_CELL_SIZE = 4; // native biome resolution (4×4 blocks per cell)
const REGION_CELLS = 128; // 32 chunks × 4 cells per chunk
const REGION_TILE = REGION_CELLS * REGION_CELLS;
// Budget on the *assembled* grid (cols × rows). Both ends are O(cols·rows): the
// `cells` array here and the client's bitmap/geometry. A grid wider than this —
// any world explored across more than ~an 11k×11k block span at native
// resolution — is downsampled to a coarser cellSize so it fits, rather than
// refused. The overlay then always renders; only very large worlds trade native
// 4-block cells for coarser ones (biomes are large, so the overview still reads
// correctly). See pickDownsampleFactor.
const MAX_CELLS = 8_000_000;
const YIELD_EVERY = 8;
const REGION_FILE_RE = /^r\.(-?\d+)\.(-?\d+)\.mca$/;

interface RegionTile {
  mtimeMs: number;
  baseCellX: number; // regionX × 128, in cell units
  baseCellZ: number;
  palette: string[]; // region-local palette
  indices: Int16Array; // REGION_TILE cells: local palette index, or NO_BIOME
}

// Per-region tile cache, keyed by region file name. Held across passes by the
// caller so unchanged regions are never re-read.
export type RegionCache = Map<string, RegionTile>;

export interface BiomeGridResult {
  grid: BiomeGrid | null;
  // True when any region was (re)parsed or pruned this pass. Lets the caller
  // skip the re-assemble + write when nothing changed.
  changed: boolean;
}

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

function parseRegion(buf: Buffer, regionX: number, regionZ: number, mtimeMs: number): RegionTile {
  const palette: string[] = [];
  const paletteIndex = new Map<string, number>();
  const indices = new Int16Array(REGION_TILE).fill(NO_BIOME);

  for (const chunk of readRegion(buf)) {
    for (const { bx, bz, biome } of surfaceBiomesForChunk(chunk.root)) {
      let pi = paletteIndex.get(biome);
      if (pi === undefined) {
        pi = palette.length;
        palette.push(biome);
        paletteIndex.set(biome, pi);
      }
      // bx/bz are block offsets (0,4,8,12) → cell offsets (0..3).
      const localCol = chunk.localX * 4 + (bx >> 2);
      const localRow = chunk.localZ * 4 + (bz >> 2);
      indices[localRow * REGION_CELLS + localCol] = pi;
    }
  }

  return {
    mtimeMs,
    baseCellX: regionX * REGION_CELLS,
    baseCellZ: regionZ * REGION_CELLS,
    palette,
    indices,
  };
}

export async function buildBiomeGrid(
  regionDir: string,
  cache?: RegionCache,
  maxCells = MAX_CELLS,
): Promise<BiomeGridResult> {
  let files: string[];
  try {
    files = await readdir(regionDir);
  } catch {
    return { grid: null, changed: false }; // no region folder yet
  }

  const store: RegionCache = cache ?? new Map();
  const seen = new Set<string>();
  let changed = false;
  let parsed = 0;

  for (const file of files) {
    const m = REGION_FILE_RE.exec(file);
    if (!m) continue;
    seen.add(file);

    const full = join(regionDir, file);
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(full)).mtimeMs;
    } catch {
      continue;
    }

    const cached = store.get(file);
    if (cached && cached.mtimeMs === mtimeMs) continue; // unchanged → reuse

    let buf: Buffer;
    try {
      buf = await readFile(full);
    } catch {
      continue;
    }
    store.set(file, parseRegion(buf, Number(m[1]), Number(m[2]), mtimeMs));
    changed = true;
    if (++parsed % YIELD_EVERY === 0) await yieldToLoop();
  }

  for (const key of store.keys()) {
    if (!seen.has(key)) {
      store.delete(key);
      changed = true;
    }
  }

  // Assemble only when something changed — a steady-state pass that re-stats
  // unchanged regions does no array work and returns a null grid the caller
  // skips, so an idle world costs almost nothing.
  return { grid: changed ? assembleGrid(store, maxCells) : null, changed };
}

// Output cells a native range [min, max] occupies once tiled into f-wide blocks
// by floor-division — exactly how assembleGrid lays them out.
function bucketSpan(min: number, max: number, factor: number): number {
  return Math.floor(max / factor) - Math.floor(min / factor) + 1;
}

// Smallest integer downsample factor f such that the bounding box, tiled into
// f×f native-cell blocks, fits within `maxCells`. f=1 keeps native resolution
// (the common case); larger f trades resolution for coverage on huge worlds.
// Counts the *actual* floor-divided buckets rather than ceil(span/f): a range
// that straddles a block boundary yields one more bucket than the span implies
// (e.g. cells 9–10 with f=10 → 2 buckets, not ceil(2/10)=1), so estimating from
// the span alone can undershoot and let the real grid exceed the cap.
export function pickDownsampleFactor(
  minCellX: number,
  maxCellX: number,
  minCellZ: number,
  maxCellZ: number,
  maxCells: number,
): number {
  let f = 1;
  while (bucketSpan(minCellX, maxCellX, f) * bucketSpan(minCellZ, maxCellZ, f) > maxCells) f++;
  return f;
}

function assembleGrid(store: RegionCache, maxCells: number): BiomeGrid | null {
  let minCellX = Infinity;
  let minCellZ = Infinity;
  let maxCellX = -Infinity;
  let maxCellZ = -Infinity;
  for (const tile of store.values()) {
    for (let i = 0; i < REGION_TILE; i++) {
      if (tile.indices[i] === NO_BIOME) continue;
      const cx = tile.baseCellX + (i % REGION_CELLS);
      const cz = tile.baseCellZ + Math.floor(i / REGION_CELLS);
      if (cx < minCellX) minCellX = cx;
      if (cx > maxCellX) maxCellX = cx;
      if (cz < minCellZ) minCellZ = cz;
      if (cz > maxCellZ) maxCellZ = cz;
    }
  }
  if (!Number.isFinite(minCellX)) return null;

  const nativeCols = maxCellX - minCellX + 1;
  const nativeRows = maxCellZ - minCellZ + 1;
  // Downsample (coarsen the cellSize) just enough to fit the budget, instead of
  // refusing. Output cells tile the world on a clean cellSize lattice via
  // floor-division by the factor, so a native cell maps to exactly one output
  // cell and the grid stays addressable the same way at any resolution.
  const factor = pickDownsampleFactor(minCellX, maxCellX, minCellZ, maxCellZ, maxCells);
  const cellSize = NATIVE_CELL_SIZE * factor;
  if (factor > 1) {
    console.warn(
      `[biome-grid] ${nativeCols}×${nativeRows} native cells exceeds ${maxCells}; ` +
        `downsampling ${factor}× to ${cellSize}-block cells`,
    );
  }

  // Match pickDownsampleFactor's bucket counts exactly so cols·rows can't exceed
  // the budget the factor was chosen against.
  const outMinX = Math.floor(minCellX / factor);
  const outMinZ = Math.floor(minCellZ / factor);
  const cols = bucketSpan(minCellX, maxCellX, factor);
  const rows = bucketSpan(minCellZ, maxCellZ, factor);

  const palette: string[] = [];
  const paletteIndex = new Map<string, number>();
  const cells = new Array<number>(cols * rows).fill(NO_BIOME);

  for (const tile of store.values()) {
    // Remap the region-local palette into the shared one once per tile.
    const remap = tile.palette.map((id) => {
      let gi = paletteIndex.get(id);
      if (gi === undefined) {
        gi = palette.length;
        palette.push(id);
        paletteIndex.set(id, gi);
      }
      return gi;
    });
    for (let i = 0; i < REGION_TILE; i++) {
      const local = tile.indices[i]!;
      if (local === NO_BIOME) continue;
      const cx = tile.baseCellX + (i % REGION_CELLS);
      const cz = tile.baseCellZ + Math.floor(i / REGION_CELLS);
      // When downsampling, the last native cell falling into an output cell
      // wins — biomes cluster, so coarse cells are near-uniform anyway.
      const ocx = Math.floor(cx / factor) - outMinX;
      const ocz = Math.floor(cz / factor) - outMinZ;
      cells[ocz * cols + ocx] = remap[local]!;
    }
  }

  return { cellSize, minCellX: outMinX, minCellZ: outMinZ, cols, rows, palette, cells };
}

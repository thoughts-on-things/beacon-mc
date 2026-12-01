// The biome-overlay data contract: a coarse grid of surface biomes that
// admin-rpc writes per map (`maps/<id>/biomes.json`) and the web overlay
// reads. Kept tiny on purpose — a palette plus one index per cell — so the
// client can derive everything else (fills, outlines, hit-testing) without
// shipping geometry.
//
// Cells are addressed in *cell units*: cell (cx, cz) covers world blocks
// [cx*cellSize, (cx+1)*cellSize). With the default cellSize of 16 a cell is
// exactly one chunk. `minCellX`/`minCellZ` are the grid origin in cell units;
// `cells` is row-major (z-major) of length cols*rows, holding a palette index
// or NO_BIOME for an ungenerated cell.

export const NO_BIOME = -1;

export interface BiomeGrid {
  cellSize: number;
  minCellX: number;
  minCellZ: number;
  cols: number;
  rows: number;
  palette: string[];
  cells: number[];
}

// A boundary edge as world coordinates [x1, z1, x2, z2].
export type OutlineSegment = [number, number, number, number];

function localCol(grid: BiomeGrid, worldX: number): number {
  return Math.floor(worldX / grid.cellSize) - grid.minCellX;
}
function localRow(grid: BiomeGrid, worldZ: number): number {
  return Math.floor(worldZ / grid.cellSize) - grid.minCellZ;
}

function indexAt(grid: BiomeGrid, col: number, row: number): number {
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return NO_BIOME;
  return grid.cells[row * grid.cols + col] ?? NO_BIOME;
}

// Palette index of the biome at a world block, or NO_BIOME if outside the
// generated area.
export function biomeIndexAtWorld(grid: BiomeGrid, worldX: number, worldZ: number): number {
  return indexAt(grid, localCol(grid, worldX), localRow(grid, worldZ));
}

export function biomeIdAtWorld(grid: BiomeGrid, worldX: number, worldZ: number): string | null {
  const idx = biomeIndexAtWorld(grid, worldX, worldZ);
  return idx === NO_BIOME ? null : (grid.palette[idx] ?? null);
}

// Boundary edges of one biome: every cell side that touches a different (or
// absent) biome. Drawn as the glowing outline when a biome is hovered.
export function biomeOutline(grid: BiomeGrid, biomeIndex: number): OutlineSegment[] {
  const cs = grid.cellSize;
  const segments: OutlineSegment[] = [];
  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      if (indexAt(grid, col, row) !== biomeIndex) continue;
      const x0 = (grid.minCellX + col) * cs;
      const z0 = (grid.minCellZ + row) * cs;
      const x1 = x0 + cs;
      const z1 = z0 + cs;
      if (indexAt(grid, col - 1, row) !== biomeIndex) segments.push([x0, z0, x0, z1]);
      if (indexAt(grid, col + 1, row) !== biomeIndex) segments.push([x1, z0, x1, z1]);
      if (indexAt(grid, col, row - 1) !== biomeIndex) segments.push([x0, z0, x1, z0]);
      if (indexAt(grid, col, row + 1) !== biomeIndex) segments.push([x0, z1, x1, z1]);
    }
  }
  return segments;
}

// Distinct biome ids present in the grid, in palette order, with how many
// cells each covers — feeds an optional legend and lets the caller skip empty
// palettes.
export function biomeCellCounts(grid: BiomeGrid): Array<{ index: number; id: string; cells: number }> {
  const counts = new Array<number>(grid.palette.length).fill(0);
  for (const cell of grid.cells) {
    if (cell !== NO_BIOME && cell < counts.length) counts[cell]! += 1;
  }
  return grid.palette.map((id, index) => ({ index, id, cells: counts[index] ?? 0 }));
}

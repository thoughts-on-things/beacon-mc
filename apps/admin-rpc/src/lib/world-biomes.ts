// Surface-biome extraction from a parsed chunk's NBT.
//
// Since 1.18 a chunk root carries its sections directly (no "Level" wrapper).
// Each section's `biomes` is paletted storage over a 4×4×4 grid (64 cells, so
// one biome cell per 4×4×4 blocks), and `Heightmaps.WORLD_SURFACE` packs the
// surface height of every 1×1 column. We read the surface height at each of
// the 16 biome columns (4×4 across the chunk) and return the biome of the
// cell sitting at that height — i.e. the biome you'd see from directly above.
//
// Paletted storage and heightmaps both use Minecraft's post-1.16 packing:
// fixed bits-per-entry, entries packed low-bits-first into 64-bit longs, and
// entries never straddle a long boundary (the top `64 % bits` bits of each
// long go unused). All the bit math lives here and is unit-tested directly.

import type { NbtCompound, NbtValue } from "./mc-nbt.js";

export interface BiomeSample {
  // Chunk-local block coordinates of the sampled column (0, 4, 8, 12). The
  // caller adds the chunk origin to get world block coords.
  bx: number;
  bz: number;
  // Biome resource id, e.g. "minecraft:plains".
  biome: string;
}

// Unpacks `count` fixed-width entries from a post-1.16 packed long array.
export function unpackPaletted(
  data: readonly bigint[],
  bitsPerEntry: number,
  count: number,
): number[] {
  if (bitsPerEntry <= 0) return new Array<number>(count).fill(0);
  const out = new Array<number>(count);
  const perLong = Math.floor(64 / bitsPerEntry);
  const mask = (1n << BigInt(bitsPerEntry)) - 1n;
  for (let i = 0; i < count; i++) {
    const longIndex = Math.floor(i / perLong);
    const shift = BigInt((i % perLong) * bitsPerEntry);
    const word = BigInt.asUintN(64, data[longIndex] ?? 0n);
    out[i] = Number((word >> shift) & mask);
  }
  return out;
}

// Bits-per-entry for a palette of N entries. Biomes have no minimum (unlike
// block states' floor of 4): a 1-entry palette stores no data array at all.
export function bitsForPalette(paletteLength: number): number {
  if (paletteLength <= 1) return 0;
  return Math.max(1, Math.ceil(Math.log2(paletteLength)));
}

// Bits-per-entry for a WORLD_SURFACE heightmap, derived from the world's
// build height (sectionCount × 16). Heights run 0..height inclusive, so the
// width is ceil(log2(height + 1)) — 9 bits for a -64..319 overworld.
export function heightmapBits(sectionCount: number): number {
  const height = Math.max(1, sectionCount) * 16;
  return Math.max(1, Math.ceil(Math.log2(height + 1)));
}

// Recovers the bit width that packs `count` entries (no-cross-long) into
// exactly `longCount` longs, or null if nothing in the plausible range fits.
// Reading it back from the array length is robust to a chunk that omits
// trailing all-air sections (which would throw off a build-height guess).
export function heightmapBitsFromLength(count: number, longCount: number): number | null {
  for (let bits = 1; bits <= 15; bits++) {
    if (Math.ceil(count / Math.floor(64 / bits)) === longCount) return bits;
  }
  return null;
}

const SURFACE_HEIGHTMAP_KEYS = ["WORLD_SURFACE", "MOTION_BLOCKING"] as const;

export function surfaceBiomesForChunk(root: NbtCompound): BiomeSample[] {
  const sections = asArray(root.sections);
  if (!sections) return [];

  const bySectionY = new Map<number, NbtCompound>();
  let minSectionY = Infinity;
  let maxSectionY = -Infinity;
  for (const raw of sections) {
    const section = asCompound(raw);
    if (!section) continue;
    const y = asInt(section.Y);
    if (y == null) continue;
    bySectionY.set(y, section);
    if (y < minSectionY) minSectionY = y;
    if (y > maxSectionY) maxSectionY = y;
  }
  if (!Number.isFinite(minSectionY)) return [];

  const sectionCount = maxSectionY - minSectionY + 1;
  const worldMinY = minSectionY * 16;
  const topY = maxSectionY * 16 + 15;

  const heightmap = asCompound(root.Heightmaps);
  const surfaceLongs = heightmap ? firstLongArray(heightmap, SURFACE_HEIGHTMAP_KEYS) : null;
  // Prefer the bit width implied by the packed length; fall back to the build
  // height if the length is unexpected.
  const heights =
    surfaceLongs && surfaceLongs.length > 0
      ? unpackPaletted(
          surfaceLongs,
          heightmapBitsFromLength(256, surfaceLongs.length) ?? heightmapBits(sectionCount),
          256,
        )
      : null;

  const samples: BiomeSample[] = [];
  for (let bz = 0; bz < 4; bz++) {
    for (let bx = 0; bx < 4; bx++) {
      const blockX = bx * 4;
      const blockZ = bz * 4;
      // Heightmap value is the count of blocks above worldMinY up to the
      // first air, so the highest solid block sits at worldMinY + value - 1.
      // With no heightmap, fall back to the top of the highest section.
      const surfaceY = heights
        ? worldMinY + (heights[blockZ * 16 + blockX] ?? 0) - 1
        : topY;
      const biome = biomeAt(bySectionY, minSectionY, maxSectionY, bx, bz, surfaceY);
      if (biome) samples.push({ bx: blockX, bz: blockZ, biome });
    }
  }
  return samples;
}

function biomeAt(
  bySectionY: Map<number, NbtCompound>,
  minSectionY: number,
  maxSectionY: number,
  bx: number,
  bz: number,
  surfaceY: number,
): string | null {
  const sectionY = clamp(Math.floor(surfaceY / 16), minSectionY, maxSectionY);
  const section = bySectionY.get(sectionY);
  if (!section) return null;
  const biomes = asCompound(section.biomes);
  if (!biomes) return null;
  const palette = asStringArray(biomes.palette);
  if (!palette || palette.length === 0) return null;
  if (palette.length === 1) return palette[0]!;

  const data = asLongArray(biomes.data);
  if (!data) return palette[0]!;
  const cellY = clamp(Math.floor((surfaceY - sectionY * 16) / 4), 0, 3);
  const cellIndex = cellY * 16 + bz * 4 + bx; // biomes are YZX-ordered
  const indices = unpackPaletted(data, bitsForPalette(palette.length), 64);
  const paletteIndex = indices[cellIndex] ?? 0;
  return palette[paletteIndex] ?? palette[0]!;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// --- NBT accessors: narrow loosely-typed tag values to what we expect ------

function asArray(v: NbtValue | undefined): NbtValue[] | null {
  return Array.isArray(v) ? (v as NbtValue[]) : null;
}

function asCompound(v: NbtValue | undefined): NbtCompound | null {
  return v != null && typeof v === "object" && !Array.isArray(v)
    ? (v as NbtCompound)
    : null;
}

function asInt(v: NbtValue | undefined): number | null {
  return typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : null;
}

function asStringArray(v: NbtValue | undefined): string[] | null {
  return Array.isArray(v) && v.every((e) => typeof e === "string")
    ? (v as string[])
    : null;
}

function asLongArray(v: NbtValue | undefined): bigint[] | null {
  return Array.isArray(v) && v.every((e) => typeof e === "bigint")
    ? (v as bigint[])
    : null;
}

function firstLongArray(
  compound: NbtCompound,
  keys: readonly string[],
): bigint[] | null {
  for (const key of keys) {
    const arr = asLongArray(compound[key]);
    if (arr) return arr;
  }
  return null;
}

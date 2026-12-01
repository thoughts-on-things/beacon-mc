// Vantage output cache management — the Vantage analogue of
// map-output.ts.
//
// The generator writes each world's tile set under
// `<map-output>/vantage/<world>/`. The volume survives restarts so a boot
// doesn't lose the last render, but the subtree must be invalidated when
// the active world or a bake-affecting knob changes: a pass rewrites every
// tile it renders, yet tiles that no longer exist (world switched, caves
// toggled shrinking geometry) would otherwise linger and keep being served.

import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  VANTAGE_OUTPUT_ROOT,
  VANTAGE_SERVER_CACHE_ROOT,
} from "./vantage-paths.js";

// Bump to force a one-time purge + full re-render when the generated
// output's shape changes in a way the fields below can't express. This
// also covers pinned-Vantage-version bumps that change the on-disk tile
// format: without a purge, a version bump overwrites tiles in place while
// the old manifest.json (and any already-open viewer) still expects the
// previous format. v2: Vantage 0.3.0 introduced the VTL7/VTL8 tile format
// (manifest schema version 4). v3: Vantage 0.11.0 renders every dimension
// into one tree behind a `world.json` index, so an overworld-only tree left
// from before has neither the index nor the sibling directories.
const SIGNATURE_VERSION = 3;
const SIGNATURE_FILE = join(VANTAGE_OUTPUT_ROOT, ".beacon-render-signature.json");
// The live sidecar's cache carries its own signature: the two trees
// invalidate independently (switching modes must not wipe the other
// mode's warm cache).
const SERVER_CACHE_SIGNATURE_FILE = join(
  VANTAGE_SERVER_CACHE_ROOT,
  ".beacon-render-signature.json",
);

type OutputSignature = {
  version: number;
  generatorVersion: string;
  worldName: string;
  // Which dimensions the tree covers, and the nether's roof cut: both change
  // what a pass writes (and what a sidecar bakes) rather than merely how it
  // is served, so both belong in the invalidation key.
  dimensions: string;
  netherCeiling: number | null;
  tileChunks: number;
  radiusChunks: number;
  lightQuality: "flat" | "smooth";
  biomeBlend: boolean;
  caveY: number | null;
  gzipLevel: number;
};

export type VantageOutputSignatureInput = Omit<OutputSignature, "version">;

export async function ensureVantageOutputFresh(
  opts: VantageOutputSignatureInput,
): Promise<{ cleared: boolean }> {
  return ensureTreeFresh(VANTAGE_OUTPUT_ROOT, SIGNATURE_FILE, opts);
}

// Live-cache analogue, split in two because the live tree is split in two.
//
// The root holds one subtree per dimension (`<root>/<world>/<slug>`), so
// invalidation splits the same way:
//
//   - What makes *every* dimension stale — a different world, a generator
//     whose tile format moved — clears the root, which is also what stops a
//     world you stopped serving from leaking its cache forever.
//   - What makes *one* dimension stale — the bake knobs, and the nether's roof
//     cut — clears only that dimension's subtree.
//
// Keeping the bake knobs out of the root key is the point: the first player
// through a nether portal restarts the layout with the nether now in the
// served set, and a root-scoped key would read that as "everything changed"
// and cost everybody their warm overworld for a dimension they weren't in.
export type VantageWorldCacheInput = {
  generatorVersion: string;
  worldName: string;
};

export type VantageDimensionCacheInput = {
  netherCeiling: number | null;
  tileChunks: number;
  radiusChunks: number;
  lightQuality: "flat" | "smooth";
  biomeBlend: boolean;
  caveY: number | null;
  gzipLevel: number;
};

export async function ensureVantageServerCacheFresh(
  opts: VantageWorldCacheInput,
): Promise<{ cleared: boolean }> {
  await mkdir(VANTAGE_SERVER_CACHE_ROOT, { recursive: true });
  const next = JSON.stringify({
    version: SIGNATURE_VERSION,
    generatorVersion: opts.generatorVersion,
    worldName: opts.worldName,
  });
  const previous = await readSignature(SERVER_CACHE_SIGNATURE_FILE);
  if (previous === next) return { cleared: false };
  await clearTree(VANTAGE_SERVER_CACHE_ROOT);
  await writeFile(SERVER_CACHE_SIGNATURE_FILE, `${next}
`, "utf8");
  return { cleared: true };
}

// One dimension's cache, keyed on the settings that decide how its tiles are
// baked. The signature lives inside the subtree it governs, so clearing it is
// the same operation as clearing the cache.
export async function ensureVantageDimensionCacheFresh(
  cacheDir: string,
  opts: VantageDimensionCacheInput,
): Promise<{ cleared: boolean }> {
  await mkdir(cacheDir, { recursive: true });
  const signatureFile = join(cacheDir, DIMENSION_SIGNATURE_FILE);
  const next = JSON.stringify({
    version: SIGNATURE_VERSION,
    netherCeiling: opts.netherCeiling,
    tileChunks: opts.tileChunks,
    radiusChunks: opts.radiusChunks,
    lightQuality: opts.lightQuality,
    biomeBlend: opts.biomeBlend,
    caveY: opts.caveY,
    gzipLevel: opts.gzipLevel,
  });
  const previous = await readSignature(signatureFile);
  if (previous === next) return { cleared: false };
  await clearTree(cacheDir);
  await writeFile(signatureFile, `${next}
`, "utf8");
  return { cleared: true };
}

const DIMENSION_SIGNATURE_FILE = ".beacon-render-signature.json";

export async function resetVantageOutput(): Promise<void> {
  await clearTree(VANTAGE_OUTPUT_ROOT);
}

async function ensureTreeFresh(
  root: string,
  signatureFile: string,
  opts: VantageOutputSignatureInput,
): Promise<{ cleared: boolean }> {
  await mkdir(root, { recursive: true });
  const next = stableSignature({ version: SIGNATURE_VERSION, ...opts });
  const previous = await readSignature(signatureFile);
  if (previous === next) return { cleared: false };

  await clearTree(root);
  await writeFile(signatureFile, `${next}\n`, "utf8");
  return { cleared: true };
}

// Empty a tree without removing the root itself: the live cache root sits
// directly under root-owned /var/lib/beacon (and either root may one day be
// a mountpoint), so unlinking the directory is neither possible nor wanted.
async function clearTree(root: string): Promise<void> {
  await mkdir(root, { recursive: true });
  const entries = await readdir(root);
  await Promise.all(
    entries.map((entry) => rm(join(root, entry), { recursive: true, force: true })),
  );
}

async function readSignature(signatureFile: string): Promise<string | null> {
  try {
    return (await readFile(signatureFile, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

function stableSignature(sig: OutputSignature): string {
  return JSON.stringify({
    version: sig.version,
    generatorVersion: sig.generatorVersion,
    worldName: sig.worldName,
    dimensions: sig.dimensions,
    netherCeiling: sig.netherCeiling,
    tileChunks: sig.tileChunks,
    radiusChunks: sig.radiusChunks,
    lightQuality: sig.lightQuality,
    biomeBlend: sig.biomeBlend,
    caveY: sig.caveY,
    gzipLevel: sig.gzipLevel,
  });
}

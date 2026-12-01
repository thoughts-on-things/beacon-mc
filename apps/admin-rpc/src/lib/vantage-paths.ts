// Filesystem layout for the embedded Vantage renderer.
//
// Vantage is a single native binary that reads the world save directly and
// bakes a self-contained tile set: `manifest.json` + gzip-wrapped
// `tiles/*.vtile` geometry + one texture array + a lowres LOD pyramid. It
// needs a slice of the vanilla *client* assets (block models/textures,
// colormaps, biome data) extracted next to nothing else — admin-rpc downloads
// those per Minecraft version from Mojang (see vantage-assets.ts).
//
// Output lands under the same shared `map-output` volume Vantage uses, in its
// own `vantage/<world>/` subtree, so the web container serves it through the
// existing session-gated /map-app/* route with zero new mounts.

import { join } from "node:path";
import type { MapDimensionSlug } from "@beacon/shared/map-dimensions";
import { coerceVantageVersion } from "@beacon/shared/vantage-version";

export const DATA_DIR = process.env.DATA_DIR?.trim() || "/data";
export const MAP_OUTPUT_DIR = process.env.MAP_OUTPUT_DIR?.trim() || "/map-output";

// VANTAGE_BIN remains an escape hatch for development and custom builds. The
// normal path is populated (and upgraded) by vantage-installer.ts at runtime.
export const VANTAGE_HOME =
  process.env.VANTAGE_HOME?.trim() || "/var/lib/beacon/vantage";

export function resolveVantageBin(home: string, override?: string): string {
  return override?.trim() || join(home, "bin", "vantage");
}

export const VANTAGE_BIN = resolveVantageBin(
  VANTAGE_HOME,
  process.env.VANTAGE_BIN,
);

// "latest" follows the newest stable release that has an artifact for this
// host. A concrete semver gives operators a rollback/hold mechanism.
export const VANTAGE_VERSION =
  coerceVantageVersion(process.env.VANTAGE_VERSION) ?? "latest";

export function resolveVantageVersion(
  preference: string | null | undefined,
): string {
  return preference?.trim() || VANTAGE_VERSION;
}

export const BUNDLED_VANTAGE_BIN = "/usr/local/lib/beacon/vantage";

// Extracted client assets, one subdir per Minecraft version. This lives in the
// private vantage-data volume (the web container never mounts or serves it).
export const VANTAGE_ASSETS_ROOT =
  process.env.VANTAGE_ASSETS_DIR?.trim() || "/var/lib/beacon/vantage-assets";

// Root of everything the Vantage generator writes on the shared volume.
export const VANTAGE_OUTPUT_ROOT = join(MAP_OUTPUT_DIR, "vantage");

// One world's render output: `<root>/vantage/<world>/manifest.json` + tiles.
// Served by web at `/map-app/vantage/<world>/…`.
export function vantageOutputDir(worldName: string): string {
  return join(VANTAGE_OUTPUT_ROOT, worldName);
}

export function vantageAssetsDirFor(mcVersion: string): string {
  return join(VANTAGE_ASSETS_ROOT, mcVersion);
}

// Where the live `vantage server` sidecars listen inside this container.
// Never published to the host: web reaches them over the compose network and
// gates every request behind its own player sessions. Vantage's upstream
// default port, overridable for host-side development.
//
// Protocol v1 streams one dimension per process, so a world with a nether and
// an end runs three sidecars. They take consecutive ports from this base, in
// the fixed `MAP_DIMENSIONS` order, so the overworld keeps the port it has
// always had and a restart never reshuffles the others.
const DIMENSION_PORT_OFFSET: Record<MapDimensionSlug, number> = {
  overworld: 0,
  the_nether: 1,
  the_end: 2,
};

// The base must leave room for every offset above it, so the ceiling is the
// last port from which all three sidecars still land inside the port space.
const MAX_DIMENSION_PORT_OFFSET = Math.max(
  ...Object.values(DIMENSION_PORT_OFFSET),
);

export const VANTAGE_SERVER_PORT = (() => {
  const parsed = Number(process.env.VANTAGE_SERVER_PORT);
  return Number.isInteger(parsed) &&
    parsed > 0 &&
    parsed + MAX_DIMENSION_PORT_OFFSET < 65_536
    ? parsed
    : 8268;
})();

export function vantageServerPortFor(slug: MapDimensionSlug): number {
  return VANTAGE_SERVER_PORT + DIMENSION_PORT_OFFSET[slug];
}

// The live sidecar's on-demand tile cache. Lives on the private vantage-data
// volume (not map-output): web consumes live tiles over HTTP through the
// sidecar's protocol, never from files, so the cache stays out of the
// static /map-app tree.
export const VANTAGE_SERVER_CACHE_ROOT =
  process.env.VANTAGE_SERVER_CACHE_DIR?.trim() ||
  "/var/lib/beacon/vantage-server-cache";

// One dimension's on-demand tile cache. Each sidecar owns its own tree: two
// processes sharing one `--out` would fight over the same `.vantage-lod`
// pyramid and cache entries, which are stamped with the dimension that
// produced them.
export function vantageServerCacheDir(
  worldName: string,
  slug: MapDimensionSlug,
): string {
  return join(VANTAGE_SERVER_CACHE_ROOT, worldName, slug);
}

// Where map-focus.ts publishes the online players' positions for the
// sidecar's `--focus-file`. It sits beside the world's tile caches rather
// than inside one: the caches are wiped whenever a bake-affecting setting
// changes, this file has nothing to do with how tiles are baked, and every
// dimension's sidecar reads the same one.
export function vantageFocusFile(worldName: string): string {
  return join(VANTAGE_SERVER_CACHE_ROOT, `${worldName}.focus.json`);
}

// Where map-players.ts publishes the online roster for the sidecars'
// `--players-file`. One document serves every dimension: each sidecar
// re-marks players elsewhere as `foreign` against the dimension it streams,
// so the same file reads correctly from all of them.
export function vantagePlayersFile(worldName: string): string {
  return join(VANTAGE_SERVER_CACHE_ROOT, `${worldName}.players.json`);
}

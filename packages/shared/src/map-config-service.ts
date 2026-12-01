// Managed Vantage config: the source of truth for renderer and viewer knobs.
// Lives in the `settings` table under a singleton key.
//
// admin-rpc spawns one-shot native Vantage render passes from this config.
// The scheduler's mtime gate keeps idle worlds free of render work.

import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { settings } from "./db/index.js";
import * as schema from "./db/index.js";
import {
  coerceMapDimensionMode,
  MAP_DIMENSION_MODE_DEFAULT,
  type MapDimensionMode,
} from "./map-dimensions.js";
import {
  coerceVantageVersion,
  type VantageVersionPreference,
} from "./vantage-version.js";

export {
  coerceVantageVersion,
  VANTAGE_VERSION_PATTERN,
  type VantageVersionPreference,
} from "./vantage-version.js";
export {
  coerceMapDimensionMode,
  MAP_DIMENSION_MODES,
  type MapDimensionMode,
} from "./map-dimensions.js";

export type MapConfigDb = BetterSQLite3Database<typeof schema>;

const SETTINGS_KEY = "mc.mapConfig";

// Vantage render threads. More threads = faster renders but more CPU/disk
// contention. 1 keeps map updates a quiet background trickle: the
// friends-and-family default. The renderer is spawned under
// `nice`/`ionice` (see render-process.ts), so even a busy pass yields the
// core and disk to the game — raise this only when there are spare cores.
export const RENDER_THREAD_MIN = 1;
export const RENDER_THREAD_MAX = 6;
export const RENDER_THREAD_DEFAULT = 1;

// Native memory reserved for concurrent Vantage tile working sets. Vantage's
// own server default is derived from total physical host RAM (up to 4 GiB),
// which is the wrong signal inside Beacon: the renderer shares that host with
// Minecraft, Node, Docker, and the OS. An explicit 512 MiB ceiling is enough
// for a useful interactive + background pair at the default tile span while
// keeping a small server's remaining memory genuinely available to the game.
// Vantage accepts 64 MiB as its floor; the upper bound is an operator escape
// hatch for large dedicated hosts, not a recommendation.
export const VANTAGE_MEMORY_MIN = 64;
export const VANTAGE_MEMORY_MAX = 8192;
export const VANTAGE_MEMORY_DEFAULT = 512;

// In scheduled mode: how often admin-rpc runs a render pass, in seconds.
// Each pass is a one-shot Vantage render gated by a cheap mtime pre-scan,
// so an idle world costs nothing; the ceiling lets operators on slow disks
// batch. In live mode the same setting paces the gentle `save-all` cadence
// (with flushBeforeRender) that surfaces actively-explored terrain to the
// sidecar. 30s keeps fresh terrain landing on the map within ~a minute
// either way.
export const RENDER_INTERVAL_MIN = 15;
export const RENDER_INTERVAL_MAX = 3600;
export const RENDER_INTERVAL_DEFAULT = 30;

// Default for `flushBeforeRender`. When on, admin-rpc issues a gentle
// `save-all` over RCON before each pass so chunks loaded by online players
// hit disk and render within a render interval instead of waiting for the
// server's autosave (minutes). On by default: `save-all` (not `save-all
// flush`) schedules Paper's async chunk writes without a synchronous
// main-thread stall, and surfacing live terrain promptly is the whole point
// of a live map. Idle servers have nothing dirty to save, so the cost there
// is negligible. Operators who want zero RCON traffic can turn it off.
export const FLUSH_BEFORE_RENDER_DEFAULT = true;

// --- Map serving mode --------------------------------------------------
// "live" runs the continuous `vantage server` sidecar: tiles bake on demand
// as players look at them and the viewer streams world changes within a scan
// interval — no full render passes. "scheduled" keeps the classic batch
// `vantage render` loop, which renders the whole explored world every pass
// whether or not anyone is looking at it. Both build the low-resolution
// overview pyramid for far zoom-outs (`--lod` defaults on for the sidecar too,
// since 0.10.0); live's grows out of the tiles that have been baked, where a
// batch pass has the whole world in it up front. Live is the default; the
// supervisor falls back to scheduled automatically when the installed Vantage
// predates the server data plane (< 0.7.0).
export const MAP_MODES = ["live", "scheduled"] as const;
export type MapMode = (typeof MAP_MODES)[number];
export const MAP_MODE_DEFAULT: MapMode = "live";

// Minimum seconds between the live sidecar's world change scans. Each scan is
// a cheap region-file metadata fingerprint; 5s keeps saves appearing on the
// map promptly without measurable load.
export const VANTAGE_SCAN_INTERVAL_MIN = 1;
export const VANTAGE_SCAN_INTERVAL_MAX = 300;
export const VANTAGE_SCAN_INTERVAL_DEFAULT = 5;

// Warm unbaked overworld tiles around online players/spawn when the renderer
// is otherwise idle. This makes the first look fast, but it is the one live
// activity that spends bake memory with nobody viewing the map, so operators
// on especially tight hosts can turn it off. Secondary dimensions stay
// on-demand regardless (map-supervisor.ts).
export const VANTAGE_PREBAKE_DEFAULT = true;

// --- Dimensions --------------------------------------------------------
// Which dimensions the map covers (Vantage 0.11.0+). Batch renders write
// every dimension into one output tree indexed by `world.json`; live mode
// streams one dimension per sidecar, so "all" is also what decides how many
// sidecars the supervisor runs. See `map-dimensions.ts` for the default's
// rationale and `MAP_DIMENSIONS` for the descriptors themselves.
export const MAP_DIMENSIONS_DEFAULT: MapDimensionMode = MAP_DIMENSION_MODE_DEFAULT;

// Publish the online players' live positions to the map (Vantage 0.13.0+).
// admin-rpc holds RCON, so it is the one process that can see where people
// are standing; it republishes that as the roster Vantage serves and the
// viewer draws. On by default: /map is already session-gated to approved
// players, who can see the same names, coordinates and vitals on /players and
// the live feed. It never reaches the public Atlas map — see the Atlas map
// proxy, which serves terrain only.
export const MAP_LIVE_PLAYERS_DEFAULT = true;

// Let third-party Vantage clients (Vantage Desktop's "Servers" screen, 0.14.0+)
// connect to this beacon's map directly, with a per-player token, instead of
// only through the web viewer.
//
// Off by default, because it is the one map setting that opens a new door: the
// web map is reachable only with a beacon session, while this is a public
// endpoint on the beacon's origin that a bearer token unlocks. Everything
// behind it is still gated — approved members only, the same artifact
// allowlist, the roster included only when live players are on — but an
// operator should choose to open it rather than discover it was already open.
export const MAP_DESKTOP_CLIENTS_DEFAULT = false;

// The nether's roof cut (`--ceiling`). The dimension is sealed by bedrock and
// dense netherrack from ~y104 up, so rendered as-is a nether map is a flat
// grey plate; cutting there opens the caverns while leaving fortresses (which
// top out near y90) intact. Null keeps the full column for hosts who built on
// the roof. Vantage's own default is 104.
export const NETHER_CEILING_DEFAULT = 104;
export const NETHER_CEILING_MIN = 0;
export const NETHER_CEILING_MAX = 255;

// --- Map appearance knobs ---------------------------------------------
export const RENDER_CAVES_DEFAULT = false;

// Viewer ambient light (0 = none, 1 = fully lit).
export const AMBIENT_LIGHT_MIN = 0;
export const AMBIENT_LIGHT_MAX = 1;
export const AMBIENT_LIGHT_DEFAULT = 0;

// Camera a first-time viewer starts in. Per-user choices override it.
export const DEFAULT_FLAT_VIEW_DEFAULT = false;

// Initial viewer quality. Vantage accepts 0.5, 1, or 2.
export const RESOLUTION_CHOICES = [0.5, 1, 2] as const;
export const DEFAULT_RESOLUTION_DEFAULT = 1;

// Vantage render flags. Paths (`--assets`, `--out`) remain Beacon-owned; these
// are the complete operator-facing bake controls from `vantage render`.
export const VANTAGE_TILE_CHUNKS_MIN = 1;
export const VANTAGE_TILE_CHUNKS_MAX = 32;
export const VANTAGE_TILE_CHUNKS_DEFAULT = 8;
export const VANTAGE_RADIUS_MIN = 0;
export const VANTAGE_RADIUS_MAX = 1_000_000;
export const VANTAGE_RADIUS_DEFAULT = 0;
export const VANTAGE_GZIP_MIN = 1;
export const VANTAGE_GZIP_MAX = 12;
export const VANTAGE_GZIP_DEFAULT = 9;
export const VANTAGE_CAVE_Y_DEFAULT = 55;
export const VANTAGE_CAVE_Y_MIN = -2048;
export const VANTAGE_CAVE_Y_MAX = 2048;
export const VANTAGE_LIGHT_QUALITIES = ["flat", "smooth"] as const;
export type VantageLightQuality = (typeof VANTAGE_LIGHT_QUALITIES)[number];
export const VANTAGE_LIGHT_QUALITY_DEFAULT: VantageLightQuality = "smooth";
export const VANTAGE_BIOME_BLEND_DEFAULT = true;

// Null keeps pre-UI installs on their existing VANTAGE_VERSION environment
// default. Once an admin applies this panel, the explicit release channel is
// persisted alongside the other renderer settings.
export const VANTAGE_VERSION_DEFAULT = null;

export type MapConfig = {
  mapMode: MapMode;
  mapDimensions: MapDimensionMode;
  mapLivePlayers: boolean;
  mapDesktopClients: boolean;
  netherCeiling: number | null;
  renderThreadCount: number;
  vantageMemoryMiB: number;
  renderIntervalSeconds: number;
  vantageScanIntervalSeconds: number;
  vantagePrebake: boolean;
  flushBeforeRender: boolean;
  renderCaves: boolean;
  ambientLight: number;
  defaultFlatView: boolean;
  defaultResolution: number;
  vantageTileChunks: number;
  vantageRadiusChunks: number;
  vantageLightQuality: VantageLightQuality;
  vantageBiomeBlend: boolean;
  vantageCaveY: number | null;
  vantageGzipLevel: number;
  vantageVersion: VantageVersionPreference;
};

export const MAP_CONFIG_DEFAULTS: MapConfig = {
  mapMode: MAP_MODE_DEFAULT,
  mapDimensions: MAP_DIMENSIONS_DEFAULT,
  mapLivePlayers: MAP_LIVE_PLAYERS_DEFAULT,
  mapDesktopClients: MAP_DESKTOP_CLIENTS_DEFAULT,
  netherCeiling: NETHER_CEILING_DEFAULT,
  renderThreadCount: RENDER_THREAD_DEFAULT,
  vantageMemoryMiB: VANTAGE_MEMORY_DEFAULT,
  renderIntervalSeconds: RENDER_INTERVAL_DEFAULT,
  vantageScanIntervalSeconds: VANTAGE_SCAN_INTERVAL_DEFAULT,
  vantagePrebake: VANTAGE_PREBAKE_DEFAULT,
  flushBeforeRender: FLUSH_BEFORE_RENDER_DEFAULT,
  renderCaves: RENDER_CAVES_DEFAULT,
  ambientLight: AMBIENT_LIGHT_DEFAULT,
  defaultFlatView: DEFAULT_FLAT_VIEW_DEFAULT,
  defaultResolution: DEFAULT_RESOLUTION_DEFAULT,
  vantageTileChunks: VANTAGE_TILE_CHUNKS_DEFAULT,
  vantageRadiusChunks: VANTAGE_RADIUS_DEFAULT,
  vantageLightQuality: VANTAGE_LIGHT_QUALITY_DEFAULT,
  vantageBiomeBlend: VANTAGE_BIOME_BLEND_DEFAULT,
  vantageCaveY: VANTAGE_CAVE_Y_DEFAULT,
  vantageGzipLevel: VANTAGE_GZIP_DEFAULT,
  vantageVersion: VANTAGE_VERSION_DEFAULT,
};

export function clampRenderThreads(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return RENDER_THREAD_DEFAULT;
  return Math.min(RENDER_THREAD_MAX, Math.max(RENDER_THREAD_MIN, Math.round(n)));
}

export function clampVantageMemory(value: unknown): number {
  return clampInteger(
    value,
    VANTAGE_MEMORY_MIN,
    VANTAGE_MEMORY_MAX,
    VANTAGE_MEMORY_DEFAULT,
  );
}

export function clampRenderInterval(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return RENDER_INTERVAL_DEFAULT;
  return Math.min(
    RENDER_INTERVAL_MAX,
    Math.max(RENDER_INTERVAL_MIN, Math.round(n)),
  );
}

function coerceBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value === "true" || value === "1";
  return fallback;
}

export function coerceFlushBeforeRender(value: unknown): boolean {
  return coerceBool(value, FLUSH_BEFORE_RENDER_DEFAULT);
}

export function coerceMapMode(value: unknown): MapMode {
  return value === "live" || value === "scheduled" ? value : MAP_MODE_DEFAULT;
}

export function coerceMapDesktopClients(value: unknown): boolean {
  return coerceBool(value, MAP_DESKTOP_CLIENTS_DEFAULT);
}

export function coerceMapLivePlayers(value: unknown): boolean {
  return coerceBool(value, MAP_LIVE_PLAYERS_DEFAULT);
}

export function coerceVantagePrebake(value: unknown): boolean {
  return coerceBool(value, VANTAGE_PREBAKE_DEFAULT);
}

// `null` means `--ceiling keep`: render the nether's full column, lid and
// all. Anything else is clamped into the dimension's build range.
export function coerceNetherCeiling(value: unknown): number | null {
  if (value === null || value === "keep") return null;
  return clampInteger(
    value,
    NETHER_CEILING_MIN,
    NETHER_CEILING_MAX,
    NETHER_CEILING_DEFAULT,
  );
}

export function clampVantageScanInterval(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return VANTAGE_SCAN_INTERVAL_DEFAULT;
  return Math.min(
    VANTAGE_SCAN_INTERVAL_MAX,
    Math.max(VANTAGE_SCAN_INTERVAL_MIN, Math.round(n)),
  );
}

export function coerceRenderCaves(value: unknown): boolean {
  return coerceBool(value, RENDER_CAVES_DEFAULT);
}

export function coerceDefaultFlatView(value: unknown): boolean {
  return coerceBool(value, DEFAULT_FLAT_VIEW_DEFAULT);
}

export function clampAmbientLight(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return AMBIENT_LIGHT_DEFAULT;
  // Round to 2 decimals so the slider stores clean values.
  const clamped = Math.min(AMBIENT_LIGHT_MAX, Math.max(AMBIENT_LIGHT_MIN, n));
  return Math.round(clamped * 100) / 100;
}

export function clampResolution(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return (RESOLUTION_CHOICES as readonly number[]).includes(n)
    ? n
    : DEFAULT_RESOLUTION_DEFAULT;
}

function clampInteger(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function clampVantageTileChunks(value: unknown): number {
  return clampInteger(
    value,
    VANTAGE_TILE_CHUNKS_MIN,
    VANTAGE_TILE_CHUNKS_MAX,
    VANTAGE_TILE_CHUNKS_DEFAULT,
  );
}

export function clampVantageRadius(value: unknown): number {
  return clampInteger(
    value,
    VANTAGE_RADIUS_MIN,
    VANTAGE_RADIUS_MAX,
    VANTAGE_RADIUS_DEFAULT,
  );
}

export function clampVantageGzip(value: unknown): number {
  return clampInteger(
    value,
    VANTAGE_GZIP_MIN,
    VANTAGE_GZIP_MAX,
    VANTAGE_GZIP_DEFAULT,
  );
}

export function coerceVantageCaveY(value: unknown): number | null {
  if (value === null || value === "full") return null;
  return clampInteger(
    value,
    VANTAGE_CAVE_Y_MIN,
    VANTAGE_CAVE_Y_MAX,
    VANTAGE_CAVE_Y_DEFAULT,
  );
}

export function coerceVantageLightQuality(value: unknown): VantageLightQuality {
  return value === "flat" || value === "smooth"
    ? value
    : VANTAGE_LIGHT_QUALITY_DEFAULT;
}

export function coerceVantageBiomeBlend(value: unknown): boolean {
  return coerceBool(value, VANTAGE_BIOME_BLEND_DEFAULT);
}

export function getMapConfig(db: MapConfigDb): MapConfig {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, SETTINGS_KEY))
    .limit(1)
    .all()[0];
  if (!row) return { ...MAP_CONFIG_DEFAULTS };
  try {
    const parsed = JSON.parse(row.valueJson) as Record<string, unknown>;
    return {
      mapMode: coerceMapMode(parsed.mapMode),
      mapDimensions: coerceMapDimensionMode(parsed.mapDimensions),
      mapLivePlayers: coerceMapLivePlayers(parsed.mapLivePlayers),
      mapDesktopClients: coerceMapDesktopClients(parsed.mapDesktopClients),
      netherCeiling: coerceNetherCeiling(
        parsed.netherCeiling === undefined ? NETHER_CEILING_DEFAULT : parsed.netherCeiling,
      ),
      renderThreadCount: clampRenderThreads(parsed.renderThreadCount),
      vantageMemoryMiB: clampVantageMemory(parsed.vantageMemoryMiB),
      renderIntervalSeconds: clampRenderInterval(parsed.renderIntervalSeconds),
      vantageScanIntervalSeconds: clampVantageScanInterval(
        parsed.vantageScanIntervalSeconds,
      ),
      vantagePrebake: coerceVantagePrebake(parsed.vantagePrebake),
      flushBeforeRender: coerceFlushBeforeRender(parsed.flushBeforeRender),
      renderCaves: coerceRenderCaves(parsed.renderCaves),
      ambientLight: clampAmbientLight(parsed.ambientLight),
      defaultFlatView: coerceDefaultFlatView(parsed.defaultFlatView),
      defaultResolution: clampResolution(parsed.defaultResolution),
      vantageTileChunks: clampVantageTileChunks(parsed.vantageTileChunks),
      vantageRadiusChunks: clampVantageRadius(parsed.vantageRadiusChunks),
      vantageLightQuality: coerceVantageLightQuality(
        parsed.vantageLightQuality,
      ),
      vantageBiomeBlend: coerceVantageBiomeBlend(parsed.vantageBiomeBlend),
      // Preserve the old shared cave toggle for pre-Vantage-settings rows.
      vantageCaveY:
        parsed.vantageCaveY === undefined
          ? coerceRenderCaves(parsed.renderCaves)
            ? null
            : VANTAGE_CAVE_Y_DEFAULT
          : coerceVantageCaveY(parsed.vantageCaveY),
      vantageGzipLevel: clampVantageGzip(parsed.vantageGzipLevel),
      vantageVersion: coerceVantageVersion(parsed.vantageVersion),
    };
  } catch {
    return { ...MAP_CONFIG_DEFAULTS };
  }
}

export function setMapConfig(
  db: MapConfigDb,
  config: MapConfig,
): MapConfig {
  const cleaned: MapConfig = {
    mapMode: coerceMapMode(config.mapMode),
    mapDimensions: coerceMapDimensionMode(config.mapDimensions),
    mapLivePlayers: coerceMapLivePlayers(config.mapLivePlayers),
    mapDesktopClients: coerceMapDesktopClients(config.mapDesktopClients),
    netherCeiling: coerceNetherCeiling(config.netherCeiling),
    renderThreadCount: clampRenderThreads(config.renderThreadCount),
    vantageMemoryMiB: clampVantageMemory(config.vantageMemoryMiB),
    renderIntervalSeconds: clampRenderInterval(config.renderIntervalSeconds),
    vantageScanIntervalSeconds: clampVantageScanInterval(
      config.vantageScanIntervalSeconds,
    ),
    vantagePrebake: coerceVantagePrebake(config.vantagePrebake),
    flushBeforeRender: coerceFlushBeforeRender(config.flushBeforeRender),
    renderCaves: coerceRenderCaves(config.renderCaves),
    ambientLight: clampAmbientLight(config.ambientLight),
    defaultFlatView: coerceDefaultFlatView(config.defaultFlatView),
    defaultResolution: clampResolution(config.defaultResolution),
    vantageTileChunks: clampVantageTileChunks(config.vantageTileChunks),
    vantageRadiusChunks: clampVantageRadius(config.vantageRadiusChunks),
    vantageLightQuality: coerceVantageLightQuality(config.vantageLightQuality),
    vantageBiomeBlend: coerceVantageBiomeBlend(config.vantageBiomeBlend),
    vantageCaveY: coerceVantageCaveY(config.vantageCaveY),
    vantageGzipLevel: clampVantageGzip(config.vantageGzipLevel),
    vantageVersion: coerceVantageVersion(config.vantageVersion),
  };
  const json = JSON.stringify(cleaned);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, SETTINGS_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, SETTINGS_KEY))
      .run();
  } else {
    db.insert(settings).values({ key: SETTINGS_KEY, valueJson: json }).run();
  }
  return cleaned;
}

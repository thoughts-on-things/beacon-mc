// Backup capture policy: which non-save, regenerable files a world snapshot
// skips. Settings-table backed (singleton key), mirroring
// `backup-engine-service` / `backup-policy-service` / `backup-remotes-service`.
//
// Why this exists. A modded Minecraft world accumulates large artifacts that
// are NOT save data: Distant Horizons writes multi-GB LOD databases beside the
// real chunks, and the server keeps a `session.lock`. These rebuild themselves
// from the live world (or are recreated on boot), so a snapshot that omits them
// still restores a complete, playable world — it just re-derives the cache.
// Skipping them is the single biggest lever on snapshot size and offsite cost
// for such servers (tens of MB → 10 GB+ is routine with Distant Horizons). A
// chunk pre-generator like Chunky, by contrast, writes ordinary region files:
// that IS world data and is never excluded — restic's dedup is the only lever
// there, and it is a one-time cost, not a per-snapshot one.
//
// SAFETY (the load-bearing invariant). Every pattern in the catalog is matched
// by FILENAME, never by directory, so it can never collide with non-regenerable
// state. Distant Horizons in particular stores its `.sqlite` *inside* the
// vanilla `<world>/data/` folder — the same folder that holds scoreboards,
// player-drawn maps, raids, and command storage — so excluding the *folder*
// would be silent, permanent data loss. We exclude `**/DistantHorizons.sqlite*`
// (the filename) and leave every vanilla `.dat` untouched. Two layers enforce
// this: `excludeIsDangerous` / `safeExcludePatterns` (a runtime guard that
// drops any pattern matching a real save file — the failure mode is "back up
// too much," never "lose data"), and a unit test that asserts no catalog
// pattern matches any path in `PROTECTED_SAVE_SENTINELS`.

import { z } from "zod";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { settings } from "./db/index.js";
import * as schema from "./db/index.js";

export type BackupCaptureDb = BetterSQLite3Database<typeof schema>;

const SETTINGS_KEY = "backup.capture";

// ---------------------------------------------------------------------
// The curated catalog of regenerable, non-save files that bloat world
// snapshots. Code-reviewed and filename-anchored only (see SAFETY above).
// Adding an entry is a deliberate, reviewed act: the safety test re-runs
// every pattern against the protected sentinels, so a folder-shaped glob
// can never slip in.
// ---------------------------------------------------------------------

export type RegenerableCacheRule = {
  // Stable id (also the catalog key the UI renders).
  id: string;
  label: string;
  // One line the dashboard shows under the toggle.
  description: string;
  // Filename-anchored exclude globs (`**/<name>`). Matched by both engines:
  // restic `--exclude` and tar `--exclude`.
  patterns: string[];
};

export const REGENERABLE_CACHE_RULES: readonly RegenerableCacheRule[] = [
  {
    id: "distant-horizons",
    label: "Distant Horizons LOD cache",
    description:
      "The multi-gigabyte level-of-detail databases Distant Horizons writes beside the world. Rebuilt automatically from the live chunks, so a restore re-derives them.",
    // The `.sqlite` plus its WAL sidecars (`-wal` / `-shm`, DH 2.1.0+), across
    // every dimension and world layout. The filename is a fixed constant; only
    // the parent `…/data/` directory varies, hence the `**/` prefix. Anchored
    // to the filename so it never touches the vanilla `data/` save files that
    // share the folder.
    patterns: ["**/DistantHorizons.sqlite*"],
  },
  {
    id: "session-lock",
    label: "World session lock",
    description:
      "The single-byte lock file the server recreates on every start. Backing it up serves no purpose, and a stale copy can wedge a restore with a “failed to check session lock” error.",
    patterns: ["**/session.lock"],
  },
];

// Flattened view of every catalog pattern, in declaration order.
export const ALL_REGENERABLE_CACHE_PATTERNS: readonly string[] =
  REGENERABLE_CACHE_RULES.flatMap((rule) => rule.patterns);

// ---------------------------------------------------------------------
// Stored config
// ---------------------------------------------------------------------

export const backupCaptureConfigSchema = z.object({
  // Skip the regenerable, non-save files in `REGENERABLE_CACHE_RULES` from world
  // snapshots. Default on: it only matches files such mods create, never real
  // save data, so a vanilla server is unaffected and a modded one stops paying
  // to store (and ship offsite) a cache it can rebuild for free. Opt out to
  // capture a byte-for-byte copy including those caches.
  skipRegenerableCaches: z.boolean().default(true),
});
export type BackupCaptureConfig = z.infer<typeof backupCaptureConfigSchema>;

export const DEFAULT_BACKUP_CAPTURE_CONFIG: BackupCaptureConfig = {
  skipRegenerableCaches: true,
};

// The exclude globs in effect for `config`, already passed through the safety
// guard so a future catalog edit can never widen them into real save data.
// Empty when skipping is off — capture everything.
export function effectiveExcludePatterns(config: BackupCaptureConfig): string[] {
  if (!config.skipRegenerableCaches) return [];
  return safeExcludePatterns([...ALL_REGENERABLE_CACHE_PATTERNS]);
}

// ---------------------------------------------------------------------
// Storage (mirrors the other backup.* services)
// ---------------------------------------------------------------------

function readConfig(db: BackupCaptureDb): BackupCaptureConfig {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, SETTINGS_KEY))
    .limit(1)
    .all()[0];
  if (!row) return DEFAULT_BACKUP_CAPTURE_CONFIG;
  try {
    const parsed = backupCaptureConfigSchema.safeParse(JSON.parse(row.valueJson));
    return parsed.success ? parsed.data : DEFAULT_BACKUP_CAPTURE_CONFIG;
  } catch {
    return DEFAULT_BACKUP_CAPTURE_CONFIG;
  }
}

function writeConfig(db: BackupCaptureDb, config: BackupCaptureConfig): void {
  const json = JSON.stringify(config);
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
}

export function getBackupCaptureConfig(db: BackupCaptureDb): BackupCaptureConfig {
  return readConfig(db);
}

export function setBackupCaptureConfig(
  db: BackupCaptureDb,
  input: { skipRegenerableCaches: boolean },
): BackupCaptureConfig {
  const next: BackupCaptureConfig = {
    skipRegenerableCaches: input.skipRegenerableCaches,
  };
  writeConfig(db, next);
  return next;
}

// ---------------------------------------------------------------------
// The safety guard
// ---------------------------------------------------------------------

// Representative real-save paths that must NEVER be excluded, spanning both
// world layouts: 1.21-era Paper siblings + in-folder `DIM-1`/`DIM1`, and 26.1+
// unified `dimensions/minecraft/<dim>/` + namespaced `data/` + `players/`. The
// Distant Horizons databases are deliberately listed too (as paths that MUST be
// caught) so the test pins both directions. Used by `excludeIsDangerous` and
// the unit test.
export const PROTECTED_SAVE_SENTINELS: readonly string[] = [
  // Level metadata.
  "world/level.dat",
  "world/level.dat_old",
  // Overworld chunk + entity + POI data (1.21-era root layout).
  "world/region/r.0.0.mca",
  "world/entities/r.0.0.mca",
  "world/poi/r.0.0.mca",
  // The vanilla data/ folder — shares a directory with the DH database, so
  // this is the collision the filename anchoring protects.
  "world/data/scoreboard.dat",
  "world/data/raids.dat",
  "world/data/idcounts.dat",
  "world/data/last_id.dat",
  "world/data/random_sequences.dat",
  "world/data/map_0.dat",
  "world/data/command_storage_minecraft.dat",
  // Namespaced data/ (26.1+).
  "world/data/minecraft/scoreboard.dat",
  "world/data/minecraft/maps/1.dat",
  // Player files, both layouts.
  "world/playerdata/00000000-0000-0000-0000-000000000000.dat",
  "world/stats/00000000-0000-0000-0000-000000000000.json",
  "world/advancements/00000000-0000-0000-0000-000000000000.json",
  "world/players/data/00000000-0000-0000-0000-000000000000.dat",
  "world/players/stats/00000000-0000-0000-0000-000000000000.json",
  // In-folder dimensions (Fabric/Forge) + their data/.
  "world/DIM-1/region/r.0.0.mca",
  "world/DIM1/region/r.0.0.mca",
  "world/DIM-1/data/raids.dat",
  // Unified dimensions (26.1+).
  "world/dimensions/minecraft/overworld/region/r.0.0.mca",
  "world/dimensions/minecraft/the_nether/region/r.0.0.mca",
  "world/dimensions/minecraft/the_end/region/r.0.0.mca",
  // Paper sibling dimension folders.
  "world_nether/DIM-1/region/r.0.0.mca",
  "world_the_end/DIM1/region/r.0.0.mca",
  // A mod's *config* (captured via config/) must survive — only its cache goes.
  "config/distanthorizons/distanthorizons.toml",
  "config/chunky/tasks/world.properties",
];

// Compiles a capture glob to a RegExp matching a forward-slash path. Supports
// `**` (any number of directories, including none) and `*` (any run of
// non-separator characters) — the subset both restic and tar honor. Anchored at
// both ends. Intentionally simple and total so the guard is easy to audit.
export function excludePatternToRegExp(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        // `**/` collapses any leading directory chain (including none); a bare
        // `**` matches anything across separators.
        if (pattern[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if ("\\^$.|?+()[]{}/".includes(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

// Does an exclude glob match a given path? A trailing slash on the pattern
// (the directory-marker form, `foo/`) is normalized off so it matches the
// directory `foo`. Also matches when the pattern is filename-only (no slash)
// against the path's base name, mirroring how restic and tar treat an
// unanchored name.
export function excludeMatchesPath(pattern: string, path: string): boolean {
  const normalized =
    pattern.endsWith("/") && pattern !== "/" ? pattern.slice(0, -1) : pattern;
  const re = excludePatternToRegExp(normalized);
  if (re.test(path)) return true;
  if (!normalized.includes("/")) {
    const base = path.slice(path.lastIndexOf("/") + 1);
    return re.test(base);
  }
  return false;
}

// A path plus every ancestor directory: `a/b/c` → [`a/b/c`, `a/b`, `a`].
// Excluding a directory drops its whole subtree, so a pattern that matches any
// ancestor of a protected file would lose that file just as surely as matching
// it directly.
function pathWithAncestors(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  const out: string[] = [];
  for (let i = parts.length; i > 0; i--) out.push(parts.slice(0, i).join("/"));
  return out;
}

// True when a pattern could match any real save file — i.e. it is unsafe to
// apply. Checks the file itself AND every ancestor directory, so a folder-shaped
// glob (`**/data`, `world/data/`) that would take a protected subtree with it is
// flagged too. The guarantee the whole feature rests on.
export function excludeIsDangerous(pattern: string): boolean {
  return PROTECTED_SAVE_SENTINELS.some((sentinel) =>
    pathWithAncestors(sentinel).some((p) => excludeMatchesPath(pattern, p)),
  );
}

// Drops any pattern that could match real save data, keeping the rest. The
// failure mode is always "back up a file we could have skipped," never "skip a
// file we needed." Applied to every set of excludes before it reaches an engine.
export function safeExcludePatterns(patterns: string[]): string[] {
  return patterns.filter((pattern) => !excludeIsDangerous(pattern));
}

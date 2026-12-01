// Sanitises a Minecraft world of in-world symlinks before it boots.
//
// Minecraft 26.x's world validator refuses to load any world whose tree
// contains a symlink, throwing `ContentValidationException: Found forbidden
// symlinks: ./<world>/region->dimensions/minecraft/overworld/region` before it
// binds RCON — so the server crash-loops and Beacon's RCON verify reports a
// misleading "never accepted RCON". Beacon never plants these, but worlds
// imported/restored from another server often carry a legacy `region` bridge
// link to the 26.1+ `dimensions/.../region` data. The bytes are fine; the
// symlink is the problem. This rewrites the world so it boots, without losing
// save data. File I/O only — no DB/RCON/executor, mirroring worlds-fs.ts.

import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { isValidWorldName } from "./worlds-fs.js";

export type SymlinkSanitizeAction =
  | "dropped-alias" // redundant alias; Minecraft reads the data at the target
  | "materialized" // Minecraft reads at the link path; target moved into place
  | "removed-foreign" // escapes the world dir (forbidden + traversal risk)
  | "removed-broken"; // target no longer exists

export type SymlinkSanitizeEntry = {
  path: string;
  target: string; // raw readlink() value
  action: SymlinkSanitizeAction;
  detail?: string;
};

export type SymlinkSanitizeReport = {
  scannedRoots: string[];
  entries: SymlinkSanitizeEntry[];
};

type LogFn = (level: "info" | "warn" | "error", message: string) => void;

const toPosix = (p: string): string => p.split(path.sep).join("/");

// Dir names Minecraft reads save data from. A symlink standing in for one of
// these in a canonical position must be materialised, not dropped.
const DATA_DIR_NAMES = new Set([
  "region",
  "entities",
  "poi",
  "data",
  "playerdata",
  "stats",
  "advancements",
]);

// Is `relPath` (POSIX, relative to the world root) a canonical save-data
// location Minecraft reads at its own path? Modern dimension data
// (`dimensions/<ns>/<dim>/region`), modern player data (`players/<kind>`), or —
// only in a legacy (no dimensions/) world — a top-level data dir. A top-level
// `region` in a MODERN world is the legacy bridge position, not canonical.
// Used on a symlink's TARGET: a canonical target means the link is a redundant
// alias (drop it); a non-canonical target means MC reads via the link
// (materialise it).
function isCanonicalDataLocation(
  relPath: string,
  worldHasDimensionsFolder: boolean,
): boolean {
  const parts = relPath.split("/").filter(Boolean);
  const base = parts.at(-1);
  if (!base || !DATA_DIR_NAMES.has(base)) return false;
  if (parts[0] === "dimensions" && parts.length >= 4) return true;
  if (parts[0] === "players" && parts.length === 2) return true;
  if (!worldHasDimensionsFolder && parts.length === 1) return true;
  return false;
}

const isInside = (child: string, parent: string): boolean =>
  child === parent || child.startsWith(parent + path.sep);

// Walk one root, acting on every symlink. Recurses only into Dirent.isDirectory()
// (false for a symlink-to-dir), so links are acted on, never followed — no cycles.
async function sanitizeRoot(
  root: string,
  entries: SymlinkSanitizeEntry[],
  log?: LogFn,
): Promise<void> {
  const worldRoot = path.resolve(root);
  if (!existsSync(worldRoot)) return;
  const hasDims = existsSync(path.join(worldRoot, "dimensions"));

  const stack: string[] = [worldRoot];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let dirents: import("node:fs").Dirent[];
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue; // race / permission: skip this branch
    }
    for (const dirent of dirents) {
      const full = path.join(dir, dirent.name);
      if (dirent.isSymbolicLink()) {
        await sanitizeSymlink(full, worldRoot, hasDims, entries, log);
      } else if (dirent.isDirectory()) {
        stack.push(full);
      }
    }
  }
}

async function sanitizeSymlink(
  full: string,
  worldRoot: string,
  hasDims: boolean,
  entries: SymlinkSanitizeEntry[],
  log?: LogFn,
): Promise<void> {
  let rawTarget: string;
  try {
    rawTarget = await fs.readlink(full);
  } catch {
    return;
  }
  const resolved = path.resolve(path.dirname(full), rawTarget);
  const relS = toPosix(path.relative(worldRoot, full));
  const record = (action: SymlinkSanitizeAction, detail?: string): void => {
    entries.push({ path: full, target: rawTarget, action, detail });
  };

  // Escapes the world (forbidden + traversal risk) or dangles: nothing in-world
  // to preserve — remove it.
  if (!isInside(resolved, worldRoot)) {
    await fs.unlink(full).catch(() => {});
    record("removed-foreign");
    log?.("warn", `removed symlink escaping the world dir: ${relS} → ${rawTarget}`);
    return;
  }
  if (!existsSync(resolved)) {
    await fs.unlink(full).catch(() => {});
    record("removed-broken");
    log?.("warn", `removed broken symlink: ${relS} → ${rawTarget}`);
    return;
  }

  // The target is a canonical data location Minecraft reads at its own path, so
  // the link is a redundant alias — Minecraft loads the data at the target
  // regardless. Covers the legacy `<world>/region` →
  // `dimensions/minecraft/overworld/region` bridge and regenerable cross-kind
  // aliases (`poi` → `region`, where region stays put). Just drop the alias.
  const relT = toPosix(path.relative(worldRoot, resolved));
  if (isCanonicalDataLocation(relT, hasDims)) {
    await fs.unlink(full).catch(() => {});
    record("dropped-alias");
    log?.("info", `removed redundant world symlink: ${relS} → ${rawTarget}`);
    return;
  }

  // Otherwise Minecraft reads the content at the LINK path (a reverse dimension
  // bridge, a symlinked datapack, custom world content). Dropping it would
  // orphan the real files and silently disable that content, so materialise it:
  // move the target into the link's place. The nesting guard avoids a
  // pathological in-place move; if it trips, drop so the world can at least boot.
  const nested = isInside(full, resolved) || isInside(resolved, full);
  if (!nested) {
    try {
      await fs.unlink(full);
      await fs.rename(resolved, full);
      record("materialized", relT);
      log?.("info", `materialised world content at ${relS} (from its symlinked target)`);
      return;
    } catch (err) {
      log?.(
        "warn",
        `could not materialise ${relS}: ${
          err instanceof Error ? err.message : String(err)
        }; dropping the symlink`,
      );
    }
  }
  await fs.unlink(full).catch(() => {});
  record("dropped-alias", "unsafe-to-materialise");
  log?.("warn", `dropped un-materialisable symlink ${relS} → ${rawTarget}`);
}

// The physical dirs of one logical world: the root (holds every dimension under
// the 26.1+ layout) plus legacy nether/end siblings when present.
export function worldScanRoots(dataDir: string, worldName: string): string[] {
  const roots = [path.join(dataDir, worldName)];
  for (const suffix of ["_nether", "_the_end"]) {
    const sibling = path.join(dataDir, `${worldName}${suffix}`);
    if (existsSync(sibling)) roots.push(sibling);
  }
  return roots;
}

// Rewrites the given roots so Minecraft 26.x will load them: every in-world
// symlink becomes a real entry or is removed, without losing save data. Idempotent.
export async function sanitizeWorldSymlinks(
  roots: string[],
  log?: LogFn,
): Promise<SymlinkSanitizeReport> {
  const entries: SymlinkSanitizeEntry[] = [];
  for (const root of roots) await sanitizeRoot(root, entries, log);
  return { scannedRoots: roots, entries };
}

// Best-effort pre-boot sanitise of one named world, for the boot paths to call
// uniformly. A clean world is just a directory walk; a failure only warns and
// lets the boot proceed (the recreate self-heal + actionable error are backstops).
export async function sanitizeWorldForBoot(
  dataDir: string,
  worldName: string,
  log: LogFn,
): Promise<void> {
  if (!isValidWorldName(worldName)) return;
  try {
    const report = await sanitizeWorldSymlinks(worldScanRoots(dataDir, worldName), log);
    if (report.entries.length > 0) {
      log("info", `sanitised ${report.entries.length} symlink(s) in world '${worldName}' so it can boot`);
    }
  } catch (err) {
    log(
      "warn",
      `could not sanitise world '${worldName}' symlinks: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

const FORBIDDEN_SYMLINK_RE = /Found forbidden symlinks:\s*(.+)/i;

// Reads a boot-log tail for the symlink validation failure, returning the
// offending `link->target` entries (possibly empty when the exception is present
// but unparsed), or null when the log shows no such failure.
export function detectForbiddenSymlinkFromLog(
  logTail: string,
): { entries: string[] } | null {
  if (!logTail) return null;
  const match = FORBIDDEN_SYMLINK_RE.exec(logTail);
  if (match) {
    const entries = (match[1] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return { entries };
  }
  if (/ContentValidationException/.test(logTail) && /symlink/i.test(logTail)) {
    return { entries: [] };
  }
  return null;
}

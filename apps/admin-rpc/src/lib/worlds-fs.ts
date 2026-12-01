// Filesystem operations over the Minecraft data directory's world folders.
//
// Beacon supports both major Java world layouts:
//
//   1.21-era Paper/Bukkit:
//     data/<name>/             - overworld (carries level.dat)
//     data/<name>_nether/      - nether dimension
//     data/<name>_the_end/     - end dimension
//
//   26.1+ Mojang/Paper:
//     data/<name>/level.dat
//     data/<name>/dimensions/minecraft/{overworld,the_nether,the_end}/...
//     data/<name>/players/{advancements,data,stats}/...
//
// We group both shapes into one logical "world" keyed by the base name.
//
// Operations on a world act on all dimension folders atomically: rename
// renames all three, delete moves all three to a staging suffix first
// and then rms them, so a crash mid-op leaves a cleanly-named ".deleting"
// trail rather than half a world.
//
// File I/O lives here so the verb layer stays pure; nothing in this file
// touches the DB, the RCON channel, or the operations executor.

import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";

const NETHER_SUFFIX = "_nether";
const END_SUFFIX = "_the_end";
const DELETING_SUFFIX = ".deleting";

export type WorldDimension = "overworld" | "nether" | "end";
export type WorldPlayerDataKind = "advancements" | "playerdata" | "stats";

export type DiskWorld = {
  // Base name (the value of itzg `LEVEL`). Never includes a dimension suffix.
  name: string;
  // Dimensions discovered on disk for this base name.
  dimensions: WorldDimension[];
  // Sum of every dimension folder's recursive size in bytes. Best-effort:
  // a permission error inside a sub-tree skips that branch rather than
  // failing the whole listing.
  sizeBytes: number;
  // Most-recent mtime across every dimension folder's top-level files.
  // Tracks "when the world was last touched" without walking every chunk.
  lastModifiedMs: number;
};

// A name must round-trip cleanly through itzg's `LEVEL` env var, a
// filesystem path segment, and our suffix-stripping grouping. Locking it
// to ASCII lowercase/digits/_- keeps every layer simple. Disallow names
// ending in a dimension suffix — they'd be ambiguous after grouping.
const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export function isValidWorldName(name: string): boolean {
  if (!NAME_PATTERN.test(name)) return false;
  if (name.endsWith(NETHER_SUFFIX)) return false;
  if (name.endsWith(END_SUFFIX)) return false;
  return true;
}

export function resolveWorldPlayerDataDir(
  dataDir: string,
  name: string,
  kind: WorldPlayerDataKind,
): string {
  const root = path.join(dataDir, name);
  const legacyName = kind === "playerdata" ? "playerdata" : kind;
  const modernName = kind === "playerdata" ? "data" : kind;
  const legacy = path.join(root, legacyName);
  const modern = path.join(root, "players", modernName);

  if (existsSync(modern)) return modern;
  if (existsSync(legacy)) return legacy;

  // 26.1+ worlds can exist before a player has generated stats or
  // advancements. Route new empty worlds to the new player-storage path so
  // the ingestors start reading as soon as files appear.
  if (isModernWorldLayout(dataDir, name)) return modern;
  return legacy;
}

// Region (`.mca`) folder for one dimension, or null if none exists yet.
//
// Three layouts are in the wild and a server can only be told apart by which
// one it wrote:
//
//   26.1+ Mojang/Paper: `<name>/dimensions/minecraft/<dim>/region`
//   1.21-era Paper/Bukkit: `<name>/region`, `<name>_nether/region`,
//     `<name>_the_end/region` — Bukkit splits the siblings out as top-level
//     worlds so plugins can address them by name.
//   Vanilla and any loader that doesn't reimplement world storage (Fabric,
//     Quilt, NeoForge, single-player saves): `<name>/region`,
//     `<name>/DIM-1/region`, `<name>/DIM1/region` — the numeric folders are
//     Notch-era dimension ids that Mojang never renamed.
//
// The vanilla shape matters for the map specifically: `listWorldsOnDisk`
// groups by top-level folder and so never had to look inside, but Vantage is
// pointed at one dimension's region directory and a Fabric server's nether
// lives nowhere else.
export function regionDirFor(
  dataDir: string,
  name: string,
  dim: WorldDimension,
): string | null {
  const modernFolder =
    dim === "overworld" ? "overworld" : dim === "nether" ? "the_nether" : "the_end";
  const modern = path.join(
    dataDir,
    name,
    "dimensions",
    "minecraft",
    modernFolder,
    "region",
  );
  if (existsSync(modern)) return modern;
  const legacy = path.join(legacyDimensionDir(dataDir, name, dim), "region");
  if (existsSync(legacy)) return legacy;
  const vanillaFolder = dim === "nether" ? "DIM-1" : dim === "end" ? "DIM1" : null;
  if (vanillaFolder) {
    const vanilla = path.join(dataDir, name, vanillaFolder, "region");
    if (existsSync(vanilla)) return vanilla;
  }
  return null;
}

// The dimensions of a world that actually have chunk data on disk.
//
// `listWorldsOnDisk` reports which dimension *folders* a world has, which is
// what the worlds UI wants. The map needs the stricter test: Vantage
// discovers dimensions by their region files and refuses to stream one it
// cannot find, so pointing a sidecar at an empty dimension exits the process
// — and a Paper server creates `the_nether`/`the_end` on boot, long before
// anybody walks through a portal.
export async function dimensionsWithRegionData(
  dataDir: string,
  name: string,
): Promise<WorldDimension[]> {
  const dims: WorldDimension[] = [];
  for (const dim of ["overworld", "nether", "end"] as const) {
    if (await hasRegionFiles(regionDirFor(dataDir, name, dim))) dims.push(dim);
  }
  return dims;
}

async function hasRegionFiles(dir: string | null): Promise<boolean> {
  if (!dir) return false;
  try {
    const entries = await fs.readdir(dir);
    return entries.some((entry) => entry.endsWith(".mca"));
  } catch {
    return false;
  }
}

// Top-level directories under DATA_DIR that look like world overworld
// folders. The signal is "contains a `level.dat`" — anything else (the
// loader's mods/, plugins/, logs/, etc.) is ignored.
export async function listWorldsOnDisk(dataDir: string): Promise<DiskWorld[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dataDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }

  const overworldNames: string[] = [];
  for (const entry of entries) {
    if (entry.endsWith(NETHER_SUFFIX)) continue;
    if (entry.endsWith(END_SUFFIX)) continue;
    // Trails left by an interrupted delete: `<name>.deleting.<stamp>`.
    if (entry.includes(`${DELETING_SUFFIX}.`)) continue;
    const levelDat = path.join(dataDir, entry, "level.dat");
    try {
      const st = await fs.stat(levelDat);
      if (st.isFile()) overworldNames.push(entry);
    } catch {
      // Not a world.
    }
  }
  overworldNames.sort();

  const out: DiskWorld[] = [];
  const entrySet = new Set(entries);
  for (const name of overworldNames) {
    const dimensions = await discoverDimensions(dataDir, name, entrySet);

    let sizeBytes = 0;
    let lastModifiedMs = 0;
    for (const subdir of await physicalWorldDirs(dataDir, name)) {
      const stats = await tallyDirectory(subdir);
      sizeBytes += stats.size;
      if (stats.lastModifiedMs > lastModifiedMs) {
        lastModifiedMs = stats.lastModifiedMs;
      }
    }

    out.push({ name, dimensions, sizeBytes, lastModifiedMs });
  }
  return out;
}

// The top-level DATA_DIR entry names that make up a world on disk, relative
// to `dataDir`: one for the 26.1+ unified layout, up to three for the legacy
// split-dimension layout (`<name>`, `<name>_nether`, `<name>_the_end`).
// Feeds `tar -C <dataDir> <names…>` so the produced archive is rooted at the
// world directory. Empty when the world has no overworld dir on disk.
export async function worldDirNames(
  dataDir: string,
  name: string,
): Promise<string[]> {
  const dirs = await physicalWorldDirs(dataDir, name);
  return dirs.map((dir) => path.basename(dir));
}

export async function worldExistsOnDisk(
  dataDir: string,
  name: string,
): Promise<boolean> {
  if (!isValidWorldName(name)) return false;
  try {
    const st = await fs.stat(path.join(dataDir, name, "level.dat"));
    return st.isFile();
  } catch {
    return false;
  }
}

// Moves every dimension folder to a sibling `<name>.deleting.<ts>` path
// first, then recursively removes them. The staging step is what gives
// us atomicity-against-crash: if the process dies mid-delete, the next
// boot sees `.deleting` folders that the listing filter ignores, so a
// half-deleted world never resurfaces in the UI.
export async function deleteWorldFromDisk(
  dataDir: string,
  name: string,
): Promise<void> {
  if (!isValidWorldName(name)) {
    throw new Error(`invalid world name: ${name}`);
  }
  const stamp = `${Date.now()}`;
  const dirs = await physicalWorldDirs(dataDir, name);
  const staged: string[] = [];
  for (const live of dirs) {
    const grave = `${live}${DELETING_SUFFIX}.${stamp}`;
    await fs.rename(live, grave);
    staged.push(grave);
  }
  for (const grave of staged) {
    await fs.rm(grave, { recursive: true, force: true });
  }
}

// Renames every dimension folder. Refuses if the destination already
// has any of the target dimensions. No-op when from === to.
export async function renameWorldOnDisk(
  dataDir: string,
  from: string,
  to: string,
): Promise<void> {
  if (from === to) return;
  if (!isValidWorldName(from)) {
    throw new Error(`invalid source world name: ${from}`);
  }
  if (!isValidWorldName(to)) {
    throw new Error(`invalid target world name: ${to}`);
  }
  const conflictDims: WorldDimension[] = ["overworld", "nether", "end"];
  for (const dim of conflictDims) {
    const dest = legacyDimensionDir(dataDir, to, dim);
    let exists = false;
    try {
      await fs.access(dest);
      exists = true;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      // Only ENOENT means "free": any other access error (permissions,
      // not-a-dir, …) is itself a reason to refuse the rename.
      if (e.code !== "ENOENT") throw err;
    }
    if (exists) {
      throw new Error(`target world '${to}' already has a ${dim} folder`);
    }
  }
  const dirs = await physicalWorldDirs(dataDir, from);
  const root = legacyDimensionDir(dataDir, from, "overworld");
  const ordered = [
    ...dirs.filter((dir) => dir !== root),
    ...(dirs.includes(root) ? [root] : []),
  ].filter((dir, index, all) => all.indexOf(dir) === index);
  const completed: Array<{ from: string; to: string }> = [];
  try {
    for (const src of ordered) {
      const dst = renamedWorldDir(dataDir, from, to, src);
      await fs.rename(src, dst);
      completed.push({ from: src, to: dst });
    }
  } catch (err) {
    // Best-effort rollback so a partial rename doesn't strand half a world.
    for (const step of completed.reverse()) {
      await fs.rename(step.to, step.from).catch(() => {});
    }
    throw err;
  }
}

function isModernWorldLayout(dataDir: string, name: string): boolean {
  return existsSync(path.join(dataDir, name, "dimensions", "minecraft"));
}

async function discoverDimensions(
  dataDir: string,
  name: string,
  entrySet?: ReadonlySet<string>,
): Promise<WorldDimension[]> {
  const dims: WorldDimension[] = ["overworld"];
  const minecraftDims = path.join(dataDir, name, "dimensions", "minecraft");
  if (existsSync(path.join(minecraftDims, "the_nether"))) dims.push("nether");
  if (existsSync(path.join(minecraftDims, "the_end"))) dims.push("end");
  if (dims.length > 1 || existsSync(path.join(minecraftDims, "overworld"))) {
    return dims;
  }
  const entries = entrySet ?? new Set(await fs.readdir(dataDir).catch(() => []));
  if (entries.has(`${name}${NETHER_SUFFIX}`)) dims.push("nether");
  if (entries.has(`${name}${END_SUFFIX}`)) dims.push("end");
  if (dims.length > 1) return dims;
  // Vanilla and the loaders that keep its storage (Fabric, Quilt, NeoForge)
  // nest the siblings inside the world folder under their Notch-era ids.
  if (existsSync(path.join(dataDir, name, "DIM-1"))) dims.push("nether");
  if (existsSync(path.join(dataDir, name, "DIM1"))) dims.push("end");
  return dims;
}

async function physicalWorldDirs(dataDir: string, name: string): Promise<string[]> {
  const root = legacyDimensionDir(dataDir, name, "overworld");
  try {
    await fs.access(root);
  } catch {
    return [];
  }
  if (isModernWorldLayout(dataDir, name)) return [root];

  const dirs = [root];
  for (const dim of ["nether", "end"] as const) {
    const dir = legacyDimensionDir(dataDir, name, dim);
    try {
      await fs.access(dir);
      dirs.push(dir);
    } catch {
      // Missing legacy sibling: skip.
    }
  }
  return dirs;
}

function legacyDimensionDir(
  dataDir: string,
  name: string,
  dim: WorldDimension,
): string {
  if (dim === "overworld") return path.join(dataDir, name);
  if (dim === "nether") return path.join(dataDir, `${name}${NETHER_SUFFIX}`);
  return path.join(dataDir, `${name}${END_SUFFIX}`);
}

function renamedWorldDir(
  dataDir: string,
  from: string,
  to: string,
  source: string,
): string {
  const oldRoot = legacyDimensionDir(dataDir, from, "overworld");
  if (source === oldRoot) return legacyDimensionDir(dataDir, to, "overworld");
  const oldNether = legacyDimensionDir(dataDir, from, "nether");
  if (source === oldNether) return legacyDimensionDir(dataDir, to, "nether");
  return legacyDimensionDir(dataDir, to, "end");
}

// Newest mtime across a world's `region` files — the change signal the
// Vantage render scheduler gates on. A chunk save rewrites (or adds) the
// owning `region/*.mca` file, bumping its mtime, so this reliably rises
// when explored terrain hits disk. Cheaper than `tallyDirectory`: it
// walks directories to locate `region/` folders but only ever `stat`s
// the files *inside* them (a few hundred .mca even on a large world),
// not every chunk/poi/entity file in the tree. Returns 0 when the world
// is absent or has no region data yet.
//
// Reliability note: `stat` mtime crosses the Docker bind mount fine — it
// is only inotify file-*watching* that doesn't propagate across it,
// which is exactly why we poll mtimes here instead of trusting Vantage's
// own `-u` watcher.
export async function worldLastModifiedMs(
  dataDir: string,
  name: string,
): Promise<number> {
  if (!isValidWorldName(name)) return 0;
  let newest = 0;
  for (const root of await physicalWorldDirs(dataDir, name)) {
    const mtime = await maxRegionFileMtime(root);
    if (mtime > newest) newest = mtime;
  }
  return newest;
}

async function maxRegionFileMtime(root: string): Promise<number> {
  let newest = 0;
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    // Only the files directly inside a `region/` folder carry the chunk
    // save signal; everywhere else we just keep descending (no per-file
    // stat) so the walk stays cheap.
    const inRegion = path.basename(dir) === "region";
    for (const entry of entries) {
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(child);
      } else if (inRegion && entry.isFile()) {
        try {
          const st = await fs.stat(child);
          if (st.mtimeMs > newest) newest = st.mtimeMs;
        } catch {
          // Race / permission: best-effort skip.
        }
      }
    }
  }
  return newest;
}

// Cheap "size + mtime" tally. Walks the directory tree but treats any
// per-entry stat failure (permission, race) as a skip rather than
// failing the listing. The numbers are advisory — a world's "size" is
// not exact-byte-load-bearing in the UI.
async function tallyDirectory(
  root: string,
): Promise<{ size: number; lastModifiedMs: number }> {
  let size = 0;
  let lastModifiedMs = 0;
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = path.join(dir, entry.name);
      try {
        const st = await fs.stat(child);
        if (st.mtimeMs > lastModifiedMs) lastModifiedMs = st.mtimeMs;
        if (st.isDirectory()) {
          stack.push(child);
        } else if (st.isFile()) {
          size += st.size;
        }
      } catch {
        // Race / permission / symlink loop: best-effort skip.
      }
    }
  }
  return { size, lastModifiedMs };
}

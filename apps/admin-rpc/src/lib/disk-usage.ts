import { spawn } from "node:child_process";
import { readdir, stat, statfs } from "node:fs/promises";

export type DiskSnapshot = {
  sizeBytes: number;
  computedAt: number;
};

export type BackupSnapshot = {
  sizeBytes: number;
  fileCount: number;
  latestAt: number | null;
  computedAt: number;
};

export type FilesystemSnapshot = {
  path: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  availableBytes: number;
  usedFraction: number;
  computedAt: number;
};

const CACHE_TTL_MS = 60_000;
const DU_TIMEOUT_MS = 5_000;
// How deep the backups walk descends. The restic repository nests pack files
// a few levels down (`<BACKUPS_DIR>/repo/data/XX/<pack>`), so the walk must go
// past the old one-level limit; the cap is only a backstop against a pathologic
// tree (or a symlink cycle, since `stat` follows links) running away.
const MAX_BACKUP_WALK_DEPTH = 16;

// Single-flight map keeps a concurrent burst of dashboard hits from
// kicking off N parallel `du` walks of the same world dir. The first
// caller in flight is reused; everyone else awaits its promise.
const inflight = new Map<string, Promise<DiskSnapshot>>();
const cache = new Map<string, DiskSnapshot>();
const backupInflight = new Map<string, Promise<BackupSnapshot>>();
const backupCache = new Map<string, BackupSnapshot>();
const filesystemInflight = new Map<string, Promise<FilesystemSnapshot>>();
const filesystemCache = new Map<string, FilesystemSnapshot>();

export type DirSizer = (path: string) => Promise<number>;
export type FilesystemReader = (path: string) => Promise<{
  bsize: number;
  blocks: number;
  bfree: number;
  bavail: number;
}>;

// Default sizer shells out to `du -sb`: busybox + GNU `du` both support
// `-b`, and it's an order of magnitude faster than recursive fs walks on
// a real Minecraft world (millions of small chunk files).
const defaultDirSizer: DirSizer = async (path) =>
  new Promise<number>((resolve, reject) => {
    const proc = spawn("du", ["-sb", path], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`du timed out after ${DU_TIMEOUT_MS}ms`));
    }, DU_TIMEOUT_MS);

    proc.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`du exited ${code}: ${stderr.trim() || "no stderr"}`));
        return;
      }
      const parsed = parseDuOutput(stdout);
      if (parsed === null) {
        reject(new Error(`du produced unparseable output: ${stdout.slice(0, 200)}`));
        return;
      }
      resolve(parsed);
    });
  });

// Exported for tests. `du -sb` emits `<bytes>\t<path>\n`. Anything else
// is unexpected and we'd rather error than silently return 0.
export function parseDuOutput(output: string): number | null {
  const line = output.split("\n")[0]?.trim();
  if (!line) return null;
  const match = line.match(/^(\d+)\s/);
  if (!match) return null;
  return Number(match[1]);
}

export async function getDirectorySize(
  path: string,
  options: { now?: () => number; sizer?: DirSizer } = {},
): Promise<DiskSnapshot> {
  const now = options.now ?? Date.now;
  const sizer = options.sizer ?? defaultDirSizer;

  const cached = cache.get(path);
  if (cached && now() - cached.computedAt < CACHE_TTL_MS) return cached;

  const existing = inflight.get(path);
  if (existing) return existing;

  const promise = (async () => {
    const sizeBytes = await sizer(path);
    const snap: DiskSnapshot = { sizeBytes, computedAt: now() };
    cache.set(path, snap);
    return snap;
  })().finally(() => {
    inflight.delete(path);
  });

  inflight.set(path, promise);
  return promise;
}

export type BackupLister = (path: string) => Promise<{
  sizeBytes: number;
  fileCount: number;
  latestAt: number | null;
}>;

// Default lister enumerates top-level entries in BACKUPS_DIR and totals every
// regular file beneath them. `sizeBytes` is the *whole* tree (recursive): the
// restic repository keeps its packs nested several levels deep
// (`repo/data/XX/<pack>`), so a shallow walk silently misses nearly all of the
// bytes — which read out as a few KB "on disk" for a multi-GB world. `fileCount`
// stays a count of *top-level* entries (each tarball, plus the restic `repo/`
// dir and per-snapshot sidecars) so it remains a stable "how many things live
// here" number rather than ballooning to the repo's thousands of internal packs.
export const defaultBackupLister: BackupLister = async (path) => {
  let entries: string[];
  try {
    entries = await readdir(path);
  } catch {
    return { sizeBytes: 0, fileCount: 0, latestAt: null };
  }
  let sizeBytes = 0;
  let fileCount = 0;
  let latestAt: number | null = null;

  // mtimeMs carries fractional milliseconds; floor to an integer epoch so it
  // satisfies the `latestAt: int` RPC contract (a float would fail the
  // client-side zod parse and blank the whole disk read).
  const noteMtime = (mtimeMs: number) => {
    const m = Math.floor(mtimeMs);
    if (latestAt === null || m > latestAt) latestAt = m;
  };

  // Recursively total the bytes (and track the newest mtime) under one entry.
  const walk = async (entryPath: string, depth: number): Promise<void> => {
    let st;
    try {
      st = await stat(entryPath);
    } catch {
      return;
    }
    if (st.isFile()) {
      sizeBytes += st.size;
      noteMtime(st.mtimeMs);
      return;
    }
    if (!st.isDirectory() || depth >= MAX_BACKUP_WALK_DEPTH) return;
    noteMtime(st.mtimeMs);
    let children: string[];
    try {
      children = await readdir(entryPath);
    } catch {
      return;
    }
    for (const child of children) {
      await walk(`${entryPath}/${child}`, depth + 1);
    }
  };

  for (const name of entries) {
    if (name.startsWith(".")) continue;
    fileCount += 1;
    await walk(`${path}/${name}`, 1);
  }

  return { sizeBytes, fileCount, latestAt };
};

export async function getBackupSnapshot(
  path: string,
  options: { now?: () => number; lister?: BackupLister } = {},
): Promise<BackupSnapshot> {
  const now = options.now ?? Date.now;
  const lister = options.lister ?? defaultBackupLister;

  const cached = backupCache.get(path);
  if (cached && now() - cached.computedAt < CACHE_TTL_MS) return cached;

  const existing = backupInflight.get(path);
  if (existing) return existing;

  const promise = (async () => {
    const summary = await lister(path);
    const snap: BackupSnapshot = { ...summary, computedAt: now() };
    backupCache.set(path, snap);
    return snap;
  })().finally(() => {
    backupInflight.delete(path);
  });

  backupInflight.set(path, promise);
  return promise;
}

export async function getFilesystemUsage(
  path: string,
  options: { now?: () => number; reader?: FilesystemReader } = {},
): Promise<FilesystemSnapshot> {
  const now = options.now ?? Date.now;
  const reader = options.reader ?? statfs;

  const cached = filesystemCache.get(path);
  if (cached && now() - cached.computedAt < CACHE_TTL_MS) return cached;

  const existing = filesystemInflight.get(path);
  if (existing) return existing;

  const promise = (async () => {
    const stats = await reader(path);
    const snap = filesystemSnapshotFromStatfs(path, stats, now());
    filesystemCache.set(path, snap);
    return snap;
  })().finally(() => {
    filesystemInflight.delete(path);
  });

  filesystemInflight.set(path, promise);
  return promise;
}

export function filesystemSnapshotFromStatfs(
  path: string,
  stats: Awaited<ReturnType<FilesystemReader>>,
  computedAt: number,
): FilesystemSnapshot {
  const blockSize = stats.bsize;
  const totalBytes = stats.blocks * blockSize;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new Error(`statfs produced invalid total bytes for ${path}`);
  }

  const freeBytes = clampBytes(stats.bfree * blockSize, totalBytes);
  const availableBytes = clampBytes(stats.bavail * blockSize, totalBytes);
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  return {
    path,
    totalBytes,
    usedBytes,
    freeBytes,
    availableBytes,
    usedFraction: Math.max(0, Math.min(1, usedBytes / totalBytes)),
    computedAt,
  };
}

function clampBytes(value: number, totalBytes: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(value, totalBytes);
}

export function _resetDiskUsageCachesForTests(): void {
  cache.clear();
  backupCache.clear();
  inflight.clear();
  backupInflight.clear();
  filesystemCache.clear();
  filesystemInflight.clear();
}

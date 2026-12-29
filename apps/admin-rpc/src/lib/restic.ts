// Thin wrapper around the `restic` binary.
//
// restic (https://restic.net) gives Beacon deduplicated, incremental,
// encrypted backups with native S3/B2/R2 backends. A Minecraft world's region
// files change incrementally, so successive snapshots share almost all their
// chunks: storing and uploading only the delta instead of a fresh full tar
// every time is the single biggest lever on disk use and cloud cost.
//
// Everything here is built around an injectable `ResticRunner` so the argument
// construction and JSON parsing are unit-testable without a real binary or
// network. The default runner spawns the vendored `restic`. The pure helpers
// (`buildBackupArgs`, `parseBackupSummary`, …) are exported so tests can assert
// the exact CLI we invoke — the part we cannot integration-test in CI.

import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

// One restic invocation. Returns the raw streams + exit code; callers decide
// what a non-zero code means (some, like `init` on an existing repo, are
// tolerated).
export type ResticRunResult = { stdout: string; stderr: string; code: number };
export type ResticRunner = (
  args: string[],
  opts: { env: Record<string, string>; cwd?: string; timeoutMs?: number },
) => Promise<ResticRunResult>;

// A backup-time backstop against a wedged transfer; mirrors backup.ts.
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

// The restic binary path. Vendored into the admin-rpc image; override for a
// host-installed restic or a test shim.
export function resticBinary(): string {
  return process.env.RESTIC_BIN?.trim() || "restic";
}

// A restic repository: where the bytes live and how to unlock it. `location`
// is a restic repo spec — a local path or a backend URL (`s3:…`, `b2:…`).
export type ResticRepo = {
  location: string;
  // Empty when `encrypted` is false (the repo uses --insecure-no-password).
  password: string;
  encrypted: boolean;
  // Backend credentials for object-store repos (e.g. AWS_ACCESS_KEY_ID /
  // AWS_SECRET_ACCESS_KEY for an S3 repo). Merged into the command env. Local
  // repos leave this undefined.
  backendEnv?: Record<string, string>;
};

// Env for a repo: the repository + password + backend creds travel as env,
// never on argv, so secrets never land in a process listing or the audit
// log's args hash.
export function repoEnv(repo: ResticRepo): Record<string, string> {
  const env: Record<string, string> = {
    ...repo.backendEnv,
    RESTIC_REPOSITORY: repo.location,
    // restic is chatty about progress on a TTY; force it off for clean JSON.
    RESTIC_PROGRESS_FPS: "0",
  };
  if (repo.encrypted) env.RESTIC_PASSWORD = repo.password;
  return env;
}

// Flags that must accompany every command for an unencrypted repo.
function repoFlags(repo: ResticRepo): string[] {
  return repo.encrypted ? [] : ["--insecure-no-password"];
}

const defaultRunner: ResticRunner = (args, opts) =>
  new Promise<ResticRunResult>((resolve, reject) => {
    const proc = spawn(resticBinary(), args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`restic ${args[0]} timed out`));
    }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    proc.stdout.on("data", (c) => (stdout += c.toString("utf8")));
    proc.stderr.on("data", (c) => (stderr += c.toString("utf8")));
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? -1 });
    });
  });

export class Restic {
  private readonly run: ResticRunner;
  constructor(run: ResticRunner = defaultRunner) {
    this.run = run;
  }

  // Is the binary present and runnable? Cached by the caller; used to decide
  // whether the restic engine is available at all.
  async version(): Promise<{ ok: boolean; version: string | null }> {
    try {
      const r = await this.run(["version"], { env: {}, timeoutMs: 10_000 });
      if (r.code !== 0) return { ok: false, version: null };
      const m = r.stdout.match(/restic\s+([0-9.]+)/i);
      return { ok: true, version: m?.[1] ?? null };
    } catch {
      return { ok: false, version: null };
    }
  }

  // Initialize a repo. Idempotent: an already-initialized repo is a success,
  // not an error, so boot can call this unconditionally.
  async init(repo: ResticRepo): Promise<"created" | "existing"> {
    const r = await this.run(["init", ...repoFlags(repo)], {
      env: repoEnv(repo),
      timeoutMs: 60_000,
    });
    if (r.code === 0) return "created";
    if (isAlreadyInitialized(r.stderr)) return "existing";
    throw new Error(`restic init failed: ${formatResticError(r.stderr, r.code)}`);
  }

  // Cheap unlock probe for repair and first-run adoption paths. `snapshots`
  // reads repo metadata without touching pack data, so it validates the
  // configured password/encryption setting without making a backup.
  async canUnlock(repo: ResticRepo): Promise<{ ok: boolean; detail: string }> {
    const r = await this.run(["snapshots", "--json", ...repoFlags(repo)], {
      env: repoEnv(repo),
      timeoutMs: 60_000,
    });
    return r.code === 0
      ? { ok: true, detail: "repository unlocked" }
      : {
          ok: false,
          detail: formatResticError(r.stderr || r.stdout, r.code),
        };
  }

  // Back up `paths` (relative to `cwd`) into the repo, tagged so a snapshot
  // can be paired back to its Beacon id. Returns the new restic snapshot id
  // plus the dedup delta (bytes actually added) and the logical size.
  async backup(
    repo: ResticRepo,
    input: {
      cwd: string;
      paths: string[];
      tags: string[];
      // Exclude globs (filename-anchored regenerable caches; see
      // backup-capture-service). Each becomes a `--exclude` flag.
      excludes?: string[];
      timeoutMs?: number;
    },
  ): Promise<ResticBackupSummary & { unreadable: string[] }> {
    const r = await this.run(buildBackupArgs(repo, input), {
      env: repoEnv(repo),
      cwd: input.cwd,
      timeoutMs: input.timeoutMs,
    });
    // restic exits 3 when it could not read some of the files. The snapshot
    // holds everything else, so keep it, but report what it lacks.
    if (r.code !== 0 && r.code !== 3) {
      throw new Error(
        `restic backup failed: ${formatResticError(r.stderr || r.stdout, r.code)}`,
      );
    }
    const summary = parseBackupSummary(r.stdout);
    if (!summary) {
      throw new Error("restic backup produced no summary");
    }
    return { ...summary, unreadable: r.code === 3 ? parseBackupErrors(r.stderr) : [] };
  }

  // Restore one snapshot's files under `targetDir`. restic recreates the
  // captured (absolute) path structure beneath the target, so the caller
  // resolves the materialized paths from there.
  async restore(
    repo: ResticRepo,
    input: { snapshotId: string; targetDir: string; timeoutMs?: number },
  ): Promise<void> {
    const r = await this.run(
      [
        "restore",
        input.snapshotId,
        "--target",
        input.targetDir,
        ...repoFlags(repo),
      ],
      { env: repoEnv(repo), timeoutMs: input.timeoutMs },
    );
    if (r.code !== 0) {
      throw new Error(`restic restore failed: ${formatResticError(r.stderr, r.code)}`);
    }
  }

  // Forget the given snapshots and prune their now-unreferenced data. Beacon
  // decides *which* snapshots to forget (honoring pinned + safety exemptions),
  // so restic is only the executor here — it is never handed a keep-policy
  // that could drop a snapshot Beacon wanted to keep.
  async forget(
    repo: ResticRepo,
    input: { snapshotIds: string[]; prune: boolean },
  ): Promise<void> {
    if (input.snapshotIds.length === 0) return;
    const args = ["forget", ...input.snapshotIds, ...repoFlags(repo)];
    if (input.prune) args.push("--prune");
    const r = await this.run(args, { env: repoEnv(repo), timeoutMs: 10 * 60_000 });
    if (r.code !== 0) {
      throw new Error(`restic forget failed: ${formatResticError(r.stderr, r.code)}`);
    }
  }

  // Verify repository integrity. `--read-data-subset` samples actual pack data
  // (not just the structure) so a silent bit-rot is caught without re-reading
  // the whole repo every time.
  async check(
    repo: ResticRepo,
    input: { readDataSubset?: string } = {},
  ): Promise<{ ok: boolean; detail: string }> {
    const args = ["check", ...repoFlags(repo)];
    if (input.readDataSubset) {
      args.push("--read-data-subset", input.readDataSubset);
    }
    const r = await this.run(args, { env: repoEnv(repo), timeoutMs: 30 * 60_000 });
    return r.code === 0
      ? { ok: true, detail: "no errors were found" }
      : { ok: false, detail: oneLine(r.stderr) || oneLine(r.stdout) || "check failed" };
  }

  // Repository size + dedup stats. `restore-size` is the logical size of all
  // snapshots; `raw-data` is what is actually stored after dedup. The ratio is
  // the cost-savings headline.
  async stats(
    repo: ResticRepo,
    mode: "restore-size" | "raw-data" = "raw-data",
  ): Promise<ResticStats | null> {
    const r = await this.run(["stats", "--mode", mode, "--json", ...repoFlags(repo)], {
      env: repoEnv(repo),
      timeoutMs: 60_000,
    });
    if (r.code !== 0) return null;
    return parseStats(r.stdout);
  }

  // List the repo's snapshots (id + tags + time), used to reconcile the index
  // and to resolve a Beacon id ⇄ restic id.
  async snapshots(repo: ResticRepo): Promise<ResticSnapshotInfo[]> {
    const r = await this.run(["snapshots", "--json", ...repoFlags(repo)], {
      env: repoEnv(repo),
      timeoutMs: 60_000,
    });
    if (r.code !== 0) return [];
    return parseSnapshots(r.stdout);
  }

  // Resolve a Beacon snapshot id to the restic snapshot id *in this repo*. The
  // local id recorded on the manifest is meaningless in a remote repo because
  // `restic copy` assigns a fresh id, so the `beacon-snap=<id>` tag is the only
  // stable cross-repo handle. Returns the newest match, or null.
  async findSnapshotIdByBeaconId(
    repo: ResticRepo,
    beaconId: string,
  ): Promise<string | null> {
    const snaps = await this.snapshots(repo);
    let match: ResticSnapshotInfo | null = null;
    for (const s of snaps) {
      if (beaconIdFromTags(s.tags) === beaconId) match = s; // last wins (newest)
    }
    return match?.id ?? null;
  }

  // Stream one captured directory out of a snapshot as an (uncompressed) tar
  // on the child's stdout. Unlike `restore`, this never materializes the bytes
  // to disk and never holds autosave off — the snapshot is already an immutable
  // point-in-time — so a multi-GB world can be piped straight to an HTTP
  // response. `dir` is the path *as captured* in the snapshot; Beacon captures
  // absolute paths, so it is `<DATA_DIR>/<levelName>`. Deliberately bypasses the
  // buffering `ResticRunner` (which would hold the whole archive in memory): the
  // caller consumes `.stdout` as a stream, watches `.stderr` for a failure
  // reason, and kills the process on client disconnect. restic emits the tar
  // entries under the captured absolute path (minus the leading slash).
  dumpTarStreamProcess(
    repo: ResticRepo,
    input: { snapshotId: string; dir: string },
  ): ChildProcessByStdio<null, Readable, Readable> {
    const args = [
      "dump",
      "--archive",
      "tar",
      ...repoFlags(repo),
      input.snapshotId,
      input.dir,
    ];
    return spawn(resticBinary(), args, {
      env: { ...process.env, ...repoEnv(repo) },
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  // Copy a snapshot from this repo into another (the offsite mirror). Only the
  // chunks the destination lacks are transferred, so a nightly offsite costs
  // the delta, not a fresh full upload. Passwords travel as env
  // (RESTIC_FROM_PASSWORD for the source).
  async copy(
    from: ResticRepo,
    to: ResticRepo,
    input: { snapshotId: string; timeoutMs?: number },
  ): Promise<void> {
    const env: Record<string, string> = {
      ...repoEnv(to),
      RESTIC_FROM_REPOSITORY: from.location,
    };
    if (from.encrypted) env.RESTIC_FROM_PASSWORD = from.password;
    const args = ["copy", input.snapshotId, ...repoFlags(to)];
    if (!from.encrypted) args.push("--from-insecure-no-password");
    const r = await this.run(args, { env, timeoutMs: input.timeoutMs ?? 30 * 60_000 });
    if (r.code !== 0) {
      throw new Error(`restic copy failed: ${formatResticError(r.stderr, r.code)}`);
    }
  }
}

// ---------------------------------------------------------------------
// Pure helpers — argument construction + output parsing. Exported so unit
// tests can pin the exact CLI and JSON handling that CI cannot exercise live.
// ---------------------------------------------------------------------

export function buildBackupArgs(
  repo: ResticRepo,
  input: { paths: string[]; tags: string[]; excludes?: string[] },
): string[] {
  const args = ["backup", "--json"];
  for (const tag of input.tags) args.push("--tag", tag);
  // Exclude globs are matched by restic against each file's full path; `**/`
  // absorbs the absolute prefix so a filename-anchored rule still hits.
  for (const exclude of input.excludes ?? []) args.push("--exclude", exclude);
  args.push(...repoFlags(repo));
  args.push(...input.paths);
  return args;
}

export type ResticBackupSummary = {
  snapshotId: string;
  // Bytes added to the repo after dedup — the incremental cost of this run.
  dataAddedBytes: number;
  // Logical bytes processed — the world's on-disk size.
  totalBytesProcessed: number;
};

// Files restic had to leave out, from the JSON error lines `backup --json`
// writes to stderr.
export function parseBackupErrors(stderr: string): string[] {
  const items: string[] = [];
  for (const line of stderr.split("\n")) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.message_type === "error" && typeof obj.item === "string") items.push(obj.item);
    } catch {
      // Not JSON: a plain warning line.
    }
  }
  return [...new Set(items)];
}

// restic `backup --json` streams one JSON object per line; the last
// `summary` message carries the totals. Parse from the end so progress lines
// are skipped cheaply.
export function parseBackupSummary(stdout: string): ResticBackupSummary | null {
  const lines = stdout.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (obj.message_type === "summary") {
      return {
        snapshotId: String(obj.snapshot_id ?? ""),
        dataAddedBytes: numberOr(obj.data_added, 0),
        totalBytesProcessed: numberOr(obj.total_bytes_processed, 0),
      };
    }
  }
  return null;
}

export type ResticStats = {
  totalSizeBytes: number;
  totalFileCount: number;
};

export function parseStats(stdout: string): ResticStats | null {
  try {
    const obj = JSON.parse(stdout.trim()) as Record<string, unknown>;
    return {
      totalSizeBytes: numberOr(obj.total_size, 0),
      totalFileCount: numberOr(obj.total_file_count, 0),
    };
  } catch {
    return null;
  }
}

export type ResticSnapshotInfo = {
  id: string;
  shortId: string;
  time: string;
  tags: string[];
};

export function parseSnapshots(stdout: string): ResticSnapshotInfo[] {
  try {
    const arr = JSON.parse(stdout.trim());
    if (!Array.isArray(arr)) return [];
    return arr.map((s: Record<string, unknown>) => ({
      id: String(s.id ?? ""),
      shortId: String(s.short_id ?? ""),
      time: String(s.time ?? ""),
      tags: Array.isArray(s.tags) ? (s.tags as unknown[]).map(String) : [],
    }));
  } catch {
    return [];
  }
}

// The `snap=<id>` tag pairs a restic snapshot back to its Beacon snapshot.
export function beaconSnapshotTag(id: string): string {
  return `beacon-snap=${id}`;
}

export function beaconIdFromTags(tags: string[]): string | null {
  const t = tags.find((x) => x.startsWith("beacon-snap="));
  return t ? t.slice("beacon-snap=".length) : null;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isAlreadyInitialized(stderr: string): boolean {
  const s = stderr.toLowerCase();
  return (
    s.includes("already initialized") ||
    s.includes("config already exists") ||
    s.includes("repository master key and config already initialized")
  );
}

function oneLine(s: string): string {
  return s.trim().split("\n").filter(Boolean).slice(-1)[0]?.trim() ?? "";
}

// Turns restic's failure output into a readable, actionable message. Under
// `--json` restic emits fatal errors as an `{"message_type":"exit_error",…}`
// line rather than plain text, so a naive `oneLine(stderr)` surfaces raw JSON
// to the operator. We unwrap that to the human `message`, and special-case the
// opaque "wrong password / no key found" (exit code 12) into guidance, since it
// almost always means the repo on disk was created with a different password
// than the one currently configured.
export function formatResticError(stderr: string, code: number): string {
  const line = oneLine(stderr);
  let message = line;
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.trim()) {
      message = obj.message.trim();
    }
  } catch {
    // Not JSON — the plain stderr line is already the message.
  }
  const lower = message.toLowerCase();
  if (
    code === 12 ||
    lower.includes("wrong password") ||
    lower.includes("no key found")
  ) {
    return (
      "the backup repository exists but the configured password doesn't unlock it " +
      "(restic: wrong password or no key found). This usually means the repository " +
      "was created with different encryption settings than are configured now. " +
      "Retrieve the original password from Snapshots → Storage, or point BACKUPS_DIR " +
      "at a fresh directory to start a new repository."
    );
  }
  return message || String(code);
}

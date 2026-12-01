import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  chownSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ansi } from "./ansi.js";
import { cliVersion, compareVersions, isConcreteVersion, isReleaseBuild, normalizeVersion } from "./version.js";

/**
 * The root of the installed CLI tree. The dist entry sits at
 * `<installDir>/packages/cli/dist/<file>.js`; three parent hops land on the
 * monorepo root that install.sh extracted from the CLI image's `/app`.
 */
export function cliInstallDir(): string {
  return fileURLToPath(new URL("../../..", import.meta.url));
}

export type SelfUpdateContext = {
  target: string;
  /** Stdin/stdout are a TTY — a human is driving this. */
  interactive: boolean;
  /** Running as the web self-upgrade helper (admin-rpc spawned us). */
  isHelper: boolean;
  /** This invocation is already the re-exec after a self-update. */
  alreadyUpdated: boolean;
  /** Defaults to the running CLI version; injectable for tests. */
  currentVersion?: string;
  platform?: NodeJS.Platform;
};

/**
 * Whether to replace the host `beacon` binary before deploying the target.
 *
 * Only the interactive host path self-updates:
 * - the web self-upgrade helper already runs the target CLI image, and updating
 *   a throwaway container's copy is pointless;
 * - the re-exec'd invocation (BEACON_SELF_UPDATED set) must not loop;
 * - a source build ("0.0.0") has no published image to install.
 *
 * Runs on every host platform: {@link selfUpdateCli} picks install.sh (POSIX) or
 * install.ps1 (Windows). The lockstep model means the CLI version is the source
 * of the compose templates, so upgrading the stack to X without the CLI at X
 * would deploy X's images against X-1's templates — the drift this whole effort
 * fixes.
 */
export function shouldSelfUpdate(ctx: SelfUpdateContext): boolean {
  const currentVersion = ctx.currentVersion ?? cliVersion();
  if (!ctx.interactive || ctx.isHelper || ctx.alreadyUpdated) return false;
  if (!isReleaseBuild(currentVersion)) return false;
  return normalizeVersion(currentVersion) !== normalizeVersion(ctx.target);
}

/**
 * Replace the host `beacon` binary with the target release by running the
 * installer that ships inside this package. Returns false (never throws) on
 * failure with a manual-recovery hint; the caller aborts rather than deploying
 * target images against this older CLI's templates.
 *
 * Picks the installer for the host platform: install.ps1 (PowerShell) on Windows,
 * install.sh (POSIX `sh`) everywhere else. The installer is copied to a temp dir
 * before running because it deletes its own install directory mid-flight;
 * executing the in-place copy would yank the script out from under the shell.
 */
export function selfUpdateCli(target: string, platform: NodeJS.Platform = process.platform): boolean {
  const isWindows = platform === "win32";
  const installerName = isWindows ? "install.ps1" : "install.sh";
  const source = fileURLToPath(new URL(`../${installerName}`, import.meta.url));
  let script: string;
  try {
    script = path.join(mkdtempSync(path.join(tmpdir(), "beacon-selfupdate-")), installerName);
    copyFileSync(source, script);
  } catch (err) {
    warnSelfUpdate(target, err instanceof Error ? err.message : String(err), isWindows);
    return false;
  }

  console.log(`${ansi.bold("Updating Beacon CLI")} → ${target}`);
  // The installer extracts the CLI from the public GHCR image — no token. It
  // does need Docker, which is always present here (we just used it to deploy).
  // Plain output mid-upgrade — the installer's intro animation is for the
  // first-impression `curl … | sh`, not a self-update step.
  const [command, args] = isWindows
    ? ["powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script]]
    : ["sh", [script]];
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, BEACON_CLI_VERSION: target, BEACON_NO_ANIMATION: "1" },
  });

  if (result.status === 0) return true;
  warnSelfUpdate(
    target,
    result.error?.message ?? `installer exited ${result.status ?? "with a signal"}`,
    isWindows,
  );
  return false;
}

/**
 * The argv the re-exec runs. Omitting `--dir` is load-bearing: it means the new
 * binary re-resolves the fleet (every registered beacon), so a self-updating
 * `beacon upgrade` keeps upgrading the whole fleet. A `dir` is passed only when
 * the operator over-specified one (or the web helper, which always targets one),
 * keeping that invocation single-target across the re-exec.
 */
export function buildReExecArgs(target: string, dir?: string): string[] {
  return ["upgrade", target, "--yes", ...(dir ? ["--dir", dir] : [])];
}

/**
 * Re-run `beacon upgrade <target> --yes` with the freshly installed binary so
 * the target's compose templates are the ones that deploy. Uses the same script
 * path this process was launched from — the installer repopulates it in place —
 * and guards against re-entering self-update. Returns the child's exit code.
 */
export function reExecUpgrade(target: string, dir?: string): number {
  const result = spawnSync(process.execPath, [process.argv[1]!, ...buildReExecArgs(target, dir)], {
    stdio: "inherit",
    env: { ...process.env, BEACON_SELF_UPDATED: "1" },
  });
  if (result.error) {
    console.error(`${ansi.red("Could not re-run the upgrade with the new CLI:")} ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

function warnSelfUpdate(target: string, reason: string, isWindows = false): void {
  const manualInstall = isWindows
    ? `  $env:BEACON_CLI_VERSION="${target}"; irm https://beacon-mc.io/install.ps1 | iex`
    : `  curl -fsSL https://beacon-mc.io/install.sh | BEACON_CLI_VERSION=${target} sh`;
  console.error(
    `${ansi.red("Could not self-update the Beacon CLI")} (${reason}).\n` +
      `${ansi.dim("Upgrade aborted so the stack isn't deployed on mismatched templates.")}\n` +
      `${ansi.dim("Update the CLI manually, then re-run the upgrade:")}\n` +
      `${manualInstall}\n` +
      `  beacon upgrade ${target} --yes`,
  );
}

/**
 * The version installed at a host CLI mount, or null when unreadable. Used to
 * keep web-triggered host CLI updates MONOTONIC on multi-beacon hosts: the
 * binary is shared, so upgrading one beacon to an older release must never
 * downgrade the CLI out from under a sibling already running a newer one.
 */
export function installedHostCliVersion(mountPath: string): string | null {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(mountPath, "packages", "cli", "package.json"), "utf8"),
    ) as { version?: unknown };
    if (typeof pkg.version !== "string") return null;
    return isConcreteVersion(pkg.version) ? normalizeVersion(pkg.version) : null;
  } catch {
    return null;
  }
}

/**
 * Replace the host CLI install with this container's /app tree. Called by the
 * web-upgrade helper after a successful stack deploy — the helper image IS the
 * target CLI, so a file copy is all that's needed (no download). Best-effort:
 * a failure here doesn't roll back the stack. Fast-forward only: when the
 * installed CLI is already at or past `target`, the install is left alone
 * (an unreadable/corrupt install reads as null and is repaired by copying).
 */
export function updateHostCli(
  mountPath: string,
  target: string,
  ownerPath?: string,
): HostCliUpdateOutcome {
  const installed = installedHostCliVersion(mountPath);
  if (installed != null && compareVersions(target, installed) <= 0) {
    console.log(
      `${ansi.bold("Host CLI")} already at ${installed} (≥ ${normalizeVersion(target)}); left untouched.`,
    );
    return "skipped";
  }
  try {
    copyHostCliTree({
      sourcePath: "/app",
      mountPath,
      ownerPath: ownerPath ?? mountPath,
    });
    console.log(`${ansi.bold("Updated host CLI")} → ${target}`);
    return "updated";
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error(
      `${ansi.red("Could not update the host CLI")} (${reason}).` +
        ` The stack is upgraded, but the host \`beacon\` binary is still at the old version.\n` +
        `${ansi.dim("Update manually:")} curl -fsSL https://beacon-mc.io/install.sh | BEACON_CLI_VERSION=${target} sh`,
    );
    return "failed";
  }
}

export type HostCliUpdateOutcome = "updated" | "missing" | "failed" | "skipped";

export function hostCliUpdateStatusMessage(
  target: string,
  dir: string,
  outcome: HostCliUpdateOutcome,
): string {
  switch (outcome) {
    case "updated":
      return `Upgraded to ${target}. Host CLI updated to ${target}.`;
    case "missing":
      return (
        `Upgraded to ${target}, but this install has not recorded the host CLI path. ` +
        `Run beacon upgrade ${target} --yes --dir ${dir} on the host once so future web upgrades can update the CLI automatically.`
      );
    case "failed":
      return (
        `Upgraded to ${target}, but the host CLI update failed. ` +
        `Run beacon upgrade ${target} --yes --dir ${dir} on the host before the next upgrade.`
      );
    case "skipped":
      return (
        `Upgraded to ${target}. Host CLI is already at this version or newer; left untouched.`
      );
  }
}

export function copyHostCliTree({
  sourcePath,
  mountPath,
  ownerPath,
}: {
  sourcePath: string;
  mountPath: string;
  ownerPath: string;
}): void {
  const owner = statSync(ownerPath);
  const entry = path.join(sourcePath, "packages", "cli", "dist", "index.js");
  if (!existsSync(entry)) {
    throw new Error(`source CLI entry not found at ${entry}`);
  }
  mkdirSync(mountPath, { recursive: true });

  // Unique per attempt, NOT per process: the helper runs as PID 1 in its own
  // container, so a pid-only name collides the moment two helpers (two
  // beacons on one host) stage concurrently — one rmSync()s the tree the
  // other is mid-copy in, shredding the shared host CLI install.
  const stagingName = `.beacon-cli-next-${process.pid}-${randomBytes(4).toString("hex")}`;
  const stagingPath = path.join(mountPath, stagingName);
  rmSync(stagingPath, { recursive: true, force: true });
  mkdirSync(stagingPath, { recursive: true });

  try {
    for (const entryName of readdirSync(sourcePath)) {
      cpSync(path.join(sourcePath, entryName), path.join(stagingPath, entryName), {
        recursive: true,
        force: true,
        verbatimSymlinks: true,
      });
    }

    chmodOwnerWritable(stagingPath);
    chmodSync(
      path.join(stagingPath, "packages", "cli", "dist", "index.js"),
      0o755,
    );
    chownRecursive(stagingPath, owner.uid, owner.gid);

    emptyDirectoryExcept(mountPath, stagingName);
    for (const entryName of readdirSync(stagingPath)) {
      renameSync(path.join(stagingPath, entryName), path.join(mountPath, entryName));
    }
  } finally {
    rmSync(stagingPath, { recursive: true, force: true });
  }
}

function emptyDirectoryExcept(dir: string, keepName: string): void {
  for (const entry of readdirSync(dir)) {
    if (entry === keepName) continue;
    rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
}

function chmodOwnerWritable(target: string): void {
  const stats = lstatSync(target);
  if (stats.isSymbolicLink()) return;
  if (stats.isDirectory()) {
    chmodSync(target, stats.mode | 0o700);
    for (const entry of readdirSync(target)) {
      chmodOwnerWritable(path.join(target, entry));
    }
    return;
  }
  chmodSync(target, stats.mode | 0o600);
}

function chownRecursive(target: string, uid: number, gid: number): void {
  const stats = lstatSync(target);
  if (stats.isSymbolicLink()) return;
  if (stats.isDirectory()) {
    for (const entry of readdirSync(target)) {
      chownRecursive(path.join(target, entry), uid, gid);
    }
  }
  if (stats.uid === uid && stats.gid === gid) return;
  try {
    chownSync(target, uid, gid);
  } catch {
    throw new Error(`could not set owner on ${target}`);
  }
}

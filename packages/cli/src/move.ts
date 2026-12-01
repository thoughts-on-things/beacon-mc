// Relocate a beacon's project directory to a new path on the same host.
//
// "Moving a server" is really moving its project directory: the compose
// files, `.env`, and the two bind mounts that hold the heavy, precious data —
// `data/` (the world + logs) and `backups/` (local backup archives).
// Everything else a beacon owns is a *named* Docker volume (`map-output`
// tiles, `web-data` sqlite, caddy/tailscale state). Those are keyed off
// COMPOSE_PROJECT_NAME, which is pinned in `.env`, so once the moved stack
// comes back up it re-attaches the very same volumes by name — no data lost,
// nothing to copy. They do, however, stay physically in Docker's data-root;
// getting them onto another disk is a host-level data-root move, which we
// print as a hint whenever the destination lands on a different filesystem.
//
// Same-host only. Same filesystem → an atomic rename; cross filesystem (the
// common "off the full boot disk onto a data volume" case) → an
// `rsync -aHAX` copy, then a delete of the source.

import { mkdir, readdir, realpath, rename, rm, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import { ansi, frame } from "./ansi.js";
import { commandExists, run } from "./exec.js";
import { inspectProject, writeProjectEnvValue } from "./project.js";
import { forgetProject, rememberProject } from "./project-registry.js";
import { defaultProjectDir } from "./setup-model.js";

export class MoveError extends Error {}

export type MoveTarget = { source: string; dest: string };

// True when `child` is strictly nested inside `parent` (not equal to it).
function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

// Pure validation of a source→dest move. Resolves both to absolute paths and
// rejects the three nonsensical/destructive shapes: a no-op move, a move into
// the source's own subtree, and a move that would swallow the source's parent.
export function resolveMoveTarget(sourceDir: string, destDir: string): MoveTarget {
  const source = path.resolve(sourceDir);
  const dest = path.resolve(destDir);
  if (source === dest) {
    throw new MoveError("Source and destination are the same directory.");
  }
  if (isInside(dest, source)) {
    throw new MoveError(`Destination is inside the source (${dest} is under ${source}).`);
  }
  if (isInside(source, dest)) {
    throw new MoveError(`Source is inside the destination (${source} is under ${dest}).`);
  }
  return { source, dest };
}

// Human-readable plan body. Pure so the wording stays unit-testable.
export function buildMovePlanLines(opts: {
  source: string;
  dest: string;
  projectName: string;
  crossDevice: boolean;
}): string[] {
  return [
    `${ansi.bold("Beacon")}   ${opts.projectName}`,
    `${ansi.bold("From")}     ${opts.source}`,
    `${ansi.bold("To")}       ${opts.dest}`,
    `${ansi.bold("Mode")}     ${
      opts.crossDevice ? "copy across filesystems, then delete source" : "rename (same filesystem)"
    }`,
    "",
    ansi.dim("Moves with the directory:"),
    ansi.dim("  - docker-compose*.yml, .env, Caddyfile, tailscale-serve.json"),
    ansi.dim("  - data/    (world + logs)"),
    ansi.dim("  - backups/ (local backup archives)"),
    "",
    ansi.dim("Stays in Docker storage, re-attached by name (no data lost):"),
    ansi.dim("  - map-output (tiles), web-data (db), caddy/tailscale state, images"),
  ];
}

export type MoveProjectOptions = {
  dir: string;
  dest: string;
  yes?: boolean;
  dryRun?: boolean;
  start?: boolean;
  link?: boolean;
  // Runs `docker compose <args>` for a project dir, returning its exit code.
  // Injected (the CLI passes its own `compose` helper) so a shared-ingress
  // beacon gets `ensureIngressNetwork` + the right overlays, and so the move
  // orchestration is testable without a Docker daemon.
  runCompose: (dir: string, args: string[]) => Promise<number>;
};

export async function moveProject(opts: MoveProjectOptions): Promise<number> {
  // Operate on the *real* directory, not a symlink to it: a same-filesystem
  // `rename` of a symlink moves the link and orphans the data. A prior move of
  // the default dir leaves `~/.beacon` as a symlink (see the bridge below), so
  // a second move would hit exactly that — resolve it up front.
  const rawSource = path.resolve(opts.dir);
  let realSource = rawSource;
  try {
    realSource = await realpath(rawSource);
  } catch {
    // Missing/unreadable: leave as-is; the project check below reports it.
  }
  const sourceWasSymlink = realSource !== rawSource;

  let target: MoveTarget;
  try {
    target = resolveMoveTarget(realSource, opts.dest);
  } catch (err) {
    console.error(ansi.red(err instanceof Error ? err.message : String(err)));
    return 1;
  }
  const { source, dest } = target;

  const project = await inspectProject(source);
  // The same definition of "a beacon" the registry/status code uses: a compose
  // file alone isn't enough, the release overlay has to be there too.
  if (!project.hasCompose || !project.hasReleaseOverlay) {
    console.error(
      ansi.red(
        `No beacon project at ${source} (need docker-compose.yml + docker-compose.release.yml).`,
      ),
    );
    return 1;
  }

  const usable = await destinationUsable(dest);
  if (!usable.ok) {
    console.error(ansi.red(usable.reason));
    return 1;
  }

  const env = project.env;
  // The named volumes the move promises to preserve (map tiles, web db, certs)
  // are keyed `<project>_<volume>`, where `<project>` is COMPOSE_PROJECT_NAME.
  // If it isn't pinned in .env, Docker derives it from the directory name —
  // which changes in the move — and `up -d` at the destination would attach to
  // fresh, empty volumes, silently orphaning the originals. CLI-scaffolded
  // beacons always pin it; refuse a hand-edited one that doesn't rather than
  // lose data.
  if (!env.get("COMPOSE_PROJECT_NAME")?.trim()) {
    console.error(
      ansi.red(
        `${path.join(source, ".env")} has no COMPOSE_PROJECT_NAME. Moving would change the\n` +
          "Docker project name and orphan the named volumes (map tiles, web database, certs).\n" +
          "Add COMPOSE_PROJECT_NAME=<the name the stack already uses> (see `docker compose ls`)\n" +
          "to .env, then re-run.",
      ),
    );
    return 1;
  }
  // Same precedence as the registry's displayNameForProject so the name shown
  // here matches the fleet list.
  const projectName =
    env.get("BEACON_INSTANCE")?.trim() ||
    env.get("COMPOSE_PROJECT_NAME")?.trim() ||
    path.basename(source);
  // Compare the source's device against the nearest *existing* ancestor of the
  // destination — `dest` itself usually doesn't exist yet, and stat-ing a
  // missing path would wrongly force the slow cross-device copy on a same-disk
  // move into a new subdirectory.
  const destAnchor = await firstExistingAncestor(path.dirname(dest));
  const crossDevice = !(await sameFilesystem(source, destAnchor));

  console.log(frame("Move beacon", buildMovePlanLines({ source, dest, projectName, crossDevice })));

  if (opts.dryRun) {
    console.log(ansi.dim("\nDry run - nothing was changed."));
    return 0;
  }

  if (!opts.yes) {
    const ok = await promptYesNo(`This stops ${projectName} and moves it. Continue? [y/N] `);
    if (!ok) {
      console.log(ansi.yellow("Aborted; nothing was changed."));
      return 1;
    }
  }

  // Stop the stack so the bind mounts (data/, backups/) are released. Routed
  // through the caller's compose runner so a shared-ingress beacon gets its
  // external network ensured and the same overlays the running stack used — a
  // bare `docker compose` here could fail to stop or recreate it.
  console.log(ansi.dim("\nStopping the stack..."));
  const downCode = await opts.runCompose(source, ["down"]);
  if (downCode !== 0) {
    console.error(ansi.red("Couldn't stop the stack; not touching any files."));
    return downCode;
  }

  // From here on we mutate the filesystem. Report a failure cleanly (the stack
  // is already stopped) instead of unwinding with a stack trace.
  try {
    // Re-check the destination now the stack is down: the first check raced the
    // (potentially slow) stop, and a cross-device copy would otherwise merge
    // into whatever appeared meanwhile before we delete the source.
    const stillUsable = await destinationUsable(dest);
    if (!stillUsable.ok) {
      console.error(ansi.red(stillUsable.reason));
      return 1;
    }

    console.log(ansi.dim(`Moving ${source} -> ${dest}...`));
    const moved = await moveDirectory(source, dest, crossDevice);
    if (moved !== 0) return moved;

    // Point env + registry at the new home. BEACON_PROJECT_DIR is what
    // admin-rpc mounts for in-dashboard upgrades, so it must track the move or
    // web upgrades would bind the old (now-gone) path.
    await writeProjectEnvValue(dest, "BEACON_PROJECT_DIR", dest);
    await forgetProject(source);
    await rememberProject(dest, projectName);
  } catch (err) {
    console.error(
      ansi.red(`Move failed after stopping the stack: ${err instanceof Error ? err.message : err}`),
    );
    console.error(
      ansi.yellow(`The stack is stopped; inspect ${source} and ${dest} before re-running.`),
    );
    return 1;
  }

  // Bridge the path the operator referred to so it keeps resolving: the default
  // `~/.beacon`, or any symlink they pointed `--dir` at (which we just moved out
  // from under). Clearing a stale link first lets a repeat move re-point it.
  const shouldLink =
    (opts.link ?? true) && (sourceWasSymlink || rawSource === defaultProjectDir());
  if (shouldLink) {
    try {
      // Drop a now-dangling old symlink; no `recursive`, so a real directory is
      // left intact (the symlink/file case is all we mean to clear).
      await rm(rawSource, { force: true });
      await symlink(dest, rawSource);
      console.log(ansi.dim(`Linked ${rawSource} -> ${dest}`));
    } catch (err) {
      console.warn(
        ansi.yellow(`Could not symlink ${rawSource}: ${err instanceof Error ? err.message : err}`),
      );
    }
  }

  // Bring it back up at the new location.
  if (opts.start === false) {
    console.log(
      ansi.green("\nMoved. Stack left stopped - start it with ") +
        ansi.bold(`beacon up --dir ${dest}`),
    );
  } else {
    console.log(ansi.dim("Starting the stack at its new home..."));
    const upCode = await opts.runCompose(dest, ["up", "-d"]);
    if (upCode !== 0) {
      console.error(
        ansi.yellow(
          `Files moved, but \`docker compose up\` exited ${upCode}. Run \`beacon up --dir ${dest}\`.`,
        ),
      );
      return upCode;
    }
    console.log(ansi.green(`\nMoved ${projectName} to ${dest}.`));
  }

  if (crossDevice) printDataRootHint(dest);
  return 0;
}

async function destinationUsable(
  dest: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const st = await stat(dest);
    if (!st.isDirectory()) {
      return { ok: false, reason: `Destination ${dest} exists and is not a directory.` };
    }
    const entries = await readdir(dest);
    if (entries.length > 0) {
      return { ok: false, reason: `Destination ${dest} already exists and is not empty.` };
    }
    return { ok: true };
  } catch {
    return { ok: true }; // doesn't exist yet - fine, we'll create it
  }
}

// Nearest ancestor of `p` (including `p` itself) that exists on disk. Used to
// pick a real path to stat for the same-filesystem check when `dest` — and
// maybe some of its parents — doesn't exist yet.
async function firstExistingAncestor(p: string): Promise<string> {
  let cur = path.resolve(p);
  for (;;) {
    try {
      await stat(cur);
      return cur;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return cur; // reached the root
      cur = parent;
    }
  }
}

async function sameFilesystem(a: string, b: string): Promise<boolean> {
  try {
    const [sa, sb] = await Promise.all([stat(a), stat(b)]);
    return sa.dev === sb.dev;
  } catch {
    return false; // be conservative: treat as cross-device (copy, not rename)
  }
}

async function moveDirectory(source: string, dest: string, crossDevice: boolean): Promise<number> {
  await mkdir(path.dirname(dest), { recursive: true });
  if (!crossDevice) {
    try {
      await rename(source, dest);
      return 0;
    } catch (err) {
      // Only a genuine cross-device boundary justifies the copy+delete path.
      // Any other rename failure (the dest turned non-empty, permissions, ...)
      // must abort with the source intact rather than rsync-merge then delete.
      if ((err as NodeJS.ErrnoException).code !== "EXDEV") {
        console.error(
          ansi.red(`Couldn't move ${source} -> ${dest}: ${err instanceof Error ? err.message : err}`),
        );
        return 1;
      }
      console.warn(ansi.dim("cross-device rename; copying instead."));
    }
  }
  await mkdir(dest, { recursive: true });
  const copyCode = await copyTree(source, dest);
  if (copyCode !== 0) {
    console.error(
      ansi.red(
        `Copy failed (exit ${copyCode}); left the source at ${source} untouched. ` +
          "If this was a permission error, re-run with sudo.",
      ),
    );
    return copyCode;
  }
  // The copy succeeded, so the data is safely at `dest`. A failure to delete
  // the now-redundant source is a cleanup nuisance, never data loss — warn and
  // carry on rather than abort a move that has effectively succeeded.
  try {
    await rm(source, { recursive: true, force: true });
  } catch (err) {
    console.warn(
      ansi.yellow(
        `Copied to ${dest}, but couldn't remove the old ${source}: ` +
          `${err instanceof Error ? err.message : err}. Remove it manually.`,
      ),
    );
  }
  return 0;
}

// Prefer rsync (preserves owners/perms/hardlinks/xattrs and shows progress);
// fall back to `cp -a`. Streams to the terminal so a multi-GB world reports
// progress instead of looking hung.
async function copyTree(source: string, dest: string): Promise<number> {
  if (await commandExists("rsync")) {
    const r = await run("rsync", ["-aHAX", "--info=progress2", `${source}/`, `${dest}/`]);
    return r.code;
  }
  const r = await run("cp", ["-a", `${source}/.`, dest]);
  return r.code;
}

function printDataRootHint(dest: string): void {
  const dockerDest = path.join(path.dirname(dest), "docker");
  console.log(
    [
      "",
      ansi.dim("Note: map-output (tiles), web-data, and images still live in Docker's"),
      ansi.dim("storage on the disk you just moved off of. To relocate those too, move"),
      ansi.dim("Docker's data-root onto the same volume:"),
      ansi.dim("  sudo systemctl stop docker docker.socket"),
      ansi.dim(`  sudo rsync -aHAX /var/lib/docker/ ${dockerDest}/`),
      ansi.dim(`  echo '{ "data-root": "${dockerDest}" }' | sudo tee /etc/docker/daemon.json`),
      ansi.dim("  sudo systemctl start docker"),
    ].join("\n"),
  );
}

async function promptYesNo(question: string): Promise<boolean> {
  if (!input.isTTY || !output.isTTY) {
    console.error(
      ansi.red("Refusing to move without a TTY. Pass --yes to confirm non-interactively."),
    );
    return false;
  }
  const rl = createInterface({ input, output });
  try {
    const answer = await rl.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

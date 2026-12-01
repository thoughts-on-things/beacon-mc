import { access, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { ansi, frame } from "./ansi.js";
import { run } from "./exec.js";
import { composeArgs, projectComposeOptions } from "./project.js";
import { isSharedIngressProfile, parseEnvFile } from "./env.js";
import { removeIngressDomain } from "./ingress.js";
import { forgetProject } from "./project-registry.js";

/**
 * Named containers that Beacon ships with. Listed explicitly so a desynced
 * compose project name (e.g. user renamed the directory) can't leave orphans.
 */
const LEGACY_CONTAINERS = [
  "minecraft",
  "mc-admin-rpc",
  "mc-web",
  "mc-tailscale",
  "beacon-caddy",
  "beacon-atlas",
] as const;

const CONTAINER_ENV_KEYS = [
  "MINECRAFT_CONTAINER",
  "ADMIN_RPC_CONTAINER",
  "WEB_CONTAINER",
  "TAILSCALE_CONTAINER",
  "CADDY_CONTAINER",
  "ATLAS_CONTAINER",
] as const;

/**
 * Volumes holding regeneratable user data: world snapshots, sqlite, rendered
 * map tiles, tailscale device identity. Always removed by nuke.
 *
 * Tailscale state lives here (not in INGRESS_STATE_VOLUME_SUFFIXES) because
 * its blast radius on regen is cheap — a new tailnet auth and re-register.
 * Caddy state, by contrast, hits Let's Encrypt's per-identifier rate limit
 * (5 certs / 168h), which is externally enforced and not in the user's
 * control. Different blast radii, different defaults.
 */
const USER_DATA_VOLUME_SUFFIXES = [
  "web-data",
  "map-output",
  "tailscale-state",
  "atlas-data",
] as const;

/**
 * Volumes holding ingress state that costs an external rate limit to
 * regenerate. Preserved by default; removed only when --include-ingress-state
 * is passed. Concretely: `caddy-data` holds the Let's Encrypt cert and ACME
 * account, `caddy-config` holds Caddy's runtime config. Iterating with
 * `beacon nuke && beacon up` used to burn an LE issuance each cycle and
 * trip the 5-per-week limit; preserving these keeps the cert across cycles.
 */
const INGRESS_STATE_VOLUME_SUFFIXES = [
  "caddy-data",
  "caddy-config",
] as const;

export type NukeOptions = {
  dir: string;
  yes: boolean;
  includeIngressState?: boolean;
};

export type NukeStep = {
  label: string;
  detail: string;
};

export function buildNukePlan(
  dir: string,
  includeIngressState = false,
  env: ReadonlyMap<string, string> = new Map(),
): NukeStep[] {
  const volumes = includeIngressState
    ? [...USER_DATA_VOLUME_SUFFIXES, ...INGRESS_STATE_VOLUME_SUFFIXES]
    : USER_DATA_VOLUME_SUFFIXES;
  const containers = containerNamesFromEnv(env);
  const volumeNote = includeIngressState
    ? "(with compose-prefixed variants; ingress state included)"
    : `(with compose-prefixed variants; preserves ${INGRESS_STATE_VOLUME_SUFFIXES.join(", ")})`;
  return [
    {
      label: "Compose stack",
      detail: "docker compose down --remove-orphans (containers only; volumes handled in next step)",
    },
    {
      label: "Stray containers",
      detail: `force-remove ${containers.join(", ")}`,
    },
    {
      label: "Stray volumes",
      detail: `force-remove ${volumes.join(", ")} ${volumeNote}`,
    },
    {
      label: "Project directory",
      detail: `recursively delete ${dir} (world, backups, .env, compose files — everything)`,
    },
  ];
}

/**
 * The literal string the user must type to confirm destruction. Picked to be
 * short, unambiguous, and impossible to hit by accident from a stray newline.
 */
export const NUKE_CONFIRM_TOKEN = "nuke";

export async function nukeBeacon(opts: NukeOptions): Promise<number> {
  const dir = path.resolve(opts.dir);
  const includeIngressState = opts.includeIngressState === true;
  const env = await readOptionalProjectEnv(dir);
  const plan = buildNukePlan(dir, includeIngressState, env);

  console.log(
    frame("Beacon nuke", [
      ansi.red(ansi.bold("This destroys this Beacon project.")),
      ansi.dim(`Project directory: ${dir}`),
      "",
      ...plan.map((step) => `${ansi.red("✗")} ${ansi.bold(step.label)}  ${ansi.dim(step.detail)}`),
      "",
      ansi.yellow("There is no undo. Snapshots, world files, and the admin DB will be gone."),
      ...(includeIngressState
        ? [ansi.yellow("Caddy cert state will also be wiped. Let's Encrypt's 5-cert-per-week limit may apply on redeploy.")]
        : [ansi.dim("Caddy cert state is preserved. Pass --include-ingress-state to wipe it too.")]),
    ]),
  );

  if (!opts.yes) {
    const confirmed = await promptConfirm();
    if (!confirmed) {
      console.log(ansi.dim("Aborted. Nothing was changed."));
      return 1;
    }
  }

  // Nuke is idempotent. A step that finds nothing to delete is success, not
  // failure — what matters is the end state. We run everything quietly,
  // ignore "already gone" errors, and only ever exit non-zero if the project
  // directory still exists at the end (a real failure to delete).

  // 0. Remove this beacon's domain from the shared ingress Caddyfile before
  // tearing down its stack. If this was the last shared-ingress beacon, the
  // ingress container is stopped automatically.
  const sharedIngress = isSharedIngressProfile(env);
  if (sharedIngress) {
    const domain = env.get("BEACON_DOMAIN")?.trim();
    if (domain) {
      await removeIngressDomain(domain).catch(() => {});
    }
  }

  // 1. Stack teardown via compose. Skip entirely if there's no compose file —
  // `docker compose down` would otherwise error noisily on a clean dir.
  // No `-v`: volumes are removed selectively in step 3 so we can preserve
  // ingress state (Caddy cert) unless --include-ingress-state was passed.
  if (await fileExists(path.join(dir, "docker-compose.yml"))) {
    await run("docker", composeArgs(["down", "--remove-orphans"], await projectComposeOptions(dir)), { cwd: dir, quiet: true });
  }

  // 2. Force-remove known containers regardless of compose state.
  for (const name of containerNamesFromEnv(env)) {
    await run("docker", ["rm", "-f", "-v", name], { quiet: true });
  }

  // 3. Force-remove known volumes. Docker prefixes with the compose project
  // name; we don't know it for sure, so try both the bare name and the
  // <basename>_<suffix> form derived from the project directory.
  //
  // Ingress-state volumes (caddy-data, caddy-config) are skipped unless
  // --include-ingress-state was passed; preserving them avoids re-issuing a
  // Let's Encrypt cert on every nuke/redeploy cycle and burning the 5/week
  // per-identifier rate limit.
  const suffixesToRemove = includeIngressState
    ? [...USER_DATA_VOLUME_SUFFIXES, ...INGRESS_STATE_VOLUME_SUFFIXES]
    : USER_DATA_VOLUME_SUFFIXES;
  const projectPrefixes = composeProjectPrefixes(dir, env);
  const volumeCandidates = new Set<string>();
  for (const suffix of suffixesToRemove) {
    if (env.has("COMPOSE_PROJECT_NAME")) {
      for (const prefix of projectPrefixes) volumeCandidates.add(`${prefix}_${suffix}`);
    } else {
      volumeCandidates.add(suffix);
      for (const prefix of projectPrefixes) volumeCandidates.add(`${prefix}_${suffix}`);
    }
  }
  for (const volume of volumeCandidates) {
    await run("docker", ["volume", "rm", "-f", volume], { quiet: true });
  }

  // 4. Wipe the entire project directory: world, backups, .env, compose files,
  // and anything else the user dropped in there. `force: true` makes a missing
  // dir a no-op, so this is also idempotent.
  //
  // Docker containers (minecraft, atlas, etc.) bind-mount subpaths of `dir`
  // and write as root, so the host user can't `rm` those files directly —
  // we'd get EACCES on something like `<dir>/data/.cache`. Fall back to
  // running `rm -rf` inside a throwaway container, which has the privileges
  // docker itself used to create the files.
  let firstErr: Error | undefined;
  try {
    await rm(dir, { recursive: true, force: true });
  } catch (err) {
    firstErr = err as Error;
  }

  if (await fileExists(dir)) {
    if (firstErr) {
      console.log(
        ansi.dim(`rm failed (${firstErr.message}). Retrying via docker (files were created by containers as root)…`),
      );
    }
    const fallback = await dockerRm(dir);
    if (fallback.code !== 0 || (await fileExists(dir))) {
      console.error(ansi.red(`Could not delete ${dir}.`));
      if (firstErr) console.error(ansi.dim(`  rm:     ${firstErr.message}`));
      const stderr = fallback.stderr.trim() || fallback.stdout.trim();
      if (stderr) console.error(ansi.dim(`  docker: ${stderr}`));
      console.error(ansi.yellow(`Try: sudo rm -rf ${dir}`));
      return 1;
    }
  }

  console.log(ansi.green("Nuke complete. Run `beacon` to set up from scratch."));
  await forgetProject(dir);
  return 0;
}

/**
 * Delete `dir` from inside a throwaway alpine container. Used as a fallback
 * when the host user can't unlink root-owned files left behind by bind-mounted
 * containers. Mounts the *parent* (not `dir` itself) so the directory entry
 * for `dir` can also be removed, not just its contents.
 *
 * Refuses to run if the resolved path has no real parent (e.g. `/`) — we
 * never want to bind-mount root and `rm -rf` something inside it.
 */
export function buildDockerRmArgs(dir: string): string[] | null {
  const resolved = path.resolve(dir);
  const parent = path.dirname(resolved);
  const base = path.basename(resolved);
  if (!base || parent === resolved) return null;
  return [
    "run",
    "--rm",
    "-v",
    `${parent}:/target`,
    "alpine",
    "rm",
    "-rf",
    `/target/${base}`,
  ];
}

async function dockerRm(dir: string) {
  const args = buildDockerRmArgs(dir);
  if (!args) {
    return { code: 1, stdout: "", stderr: `refusing to nuke ${dir} via docker (no safe parent to bind-mount)` };
  }
  return run("docker", args, { quiet: true });
}

async function readOptionalProjectEnv(dir: string): Promise<Map<string, string>> {
  try {
    return parseEnvFile(await readFile(path.join(dir, ".env"), "utf8"));
  } catch {
    return new Map();
  }
}

function containerNamesFromEnv(env: ReadonlyMap<string, string>): string[] {
  const names = CONTAINER_ENV_KEYS
    .map((key) => env.get(key)?.trim())
    .filter((value): value is string => Boolean(value));
  return [...new Set(names.length > 0 ? names : LEGACY_CONTAINERS)];
}

function composeProjectPrefixes(dir: string, env: ReadonlyMap<string, string>): string[] {
  const explicit = env.get("COMPOSE_PROJECT_NAME")?.trim();
  const basename = path.basename(dir).toLowerCase().replace(/[^a-z0-9]/g, "");
  return [...new Set([explicit, basename].filter((value): value is string => Boolean(value)))];
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function promptConfirm(): Promise<boolean> {
  if (!input.isTTY || !output.isTTY) {
    console.error(
      ansi.red("Refusing to nuke without a TTY. Pass --yes to confirm non-interactively."),
    );
    return false;
  }
  const rl = createInterface({ input, output });
  try {
    const answer = await rl.question(
      `Type ${ansi.bold(NUKE_CONFIRM_TOKEN)} to confirm destruction (anything else aborts): `,
    );
    return answer.trim() === NUKE_CONFIRM_TOKEN;
  } finally {
    rl.close();
  }
}

/**
 * Compose `up` that respects the Beacon-managed Minecraft container.
 *
 * Compose creates the `minecraft` service on first deploy, but from the first
 * loadout apply onward admin-rpc reconciles its env/image out of band
 * (`lifecycle.recreate`). To compose, that container now looks "drifted" from
 * its spec (.env `MC_TYPE`/`MC_VERSION`), so a plain `docker compose up -d`
 * — deploy, upgrade (including the web self-upgrade helper), restart — would
 * recreate it from `.env` and silently revert the applied loadout (e.g. a
 * Fabric server snapping back to Paper).
 *
 * admin-rpc stamps recreated containers with `sh.beacon.managed=true`
 * (see `@beacon/shared/docker-labels`). When that label is present we split
 * the up:
 *
 *   1. `up -d --no-recreate minecraft`  — start it if stopped, never recreate
 *   2. `up -d [--force-recreate] --no-deps <every other service>`
 *
 * `--no-deps` matters: without it, compose would recreate the drifted
 * minecraft container as a dependency of admin-rpc/web. A pristine container
 * (no label — first deploy, or never touched by the dashboard) keeps the
 * plain full-stack `up`, so compose template/.env changes still apply to it.
 */
import { isBeaconManagedContainer } from "@beacon/shared/docker-labels";

import { run, type CommandResult } from "./exec.js";
import { composeArgs, type ComposeArgsOptions } from "./project.js";

export const MINECRAFT_SERVICE = "minecraft";

export type ComposeRunner = (
  command: string,
  args: string[],
  opts: { cwd?: string; quiet?: boolean; timeoutMs?: number },
) => Promise<CommandResult>;

export type ComposeUpPlan = {
  /** `docker` argv lists to run in order (each starts with "compose"). */
  commands: string[][];
  /** True when the minecraft service is excluded from recreation. */
  preservedMinecraft: boolean;
  /**
   * True when the container is managed but the service list couldn't be read,
   * so the plan fell back to a non-recreating whole-stack up: minecraft is
   * still protected, but the other services aren't individually recreated
   * (new images may not land). The caller should surface this.
   */
  servicesUnknown?: boolean;
};

/** Pure planner: which compose command(s) an `up` should run. */
export function planComposeUp(opts: {
  composeOptions: ComposeArgsOptions;
  /** Service names from `compose config --services`; null = unknown. */
  services: readonly string[] | null;
  /** True when the existing minecraft container carries the managed label. */
  minecraftManaged: boolean;
  forceRecreate?: boolean;
}): ComposeUpPlan {
  const force = opts.forceRecreate ? ["--force-recreate"] : [];
  const plain: ComposeUpPlan = {
    commands: [composeArgs(["up", "-d", ...force], opts.composeOptions)],
    preservedMinecraft: false,
  };
  // A compose-pristine container (no managed label — first deploy, never
  // touched by the dashboard) keeps the plain full-stack up so .env/template
  // changes apply to it. A managed container must never be rebuilt from .env
  // by our up, so it never takes the plain path.
  if (!opts.minecraftManaged) return plain;

  // Managed but the service list is unknown (`compose config` failed). We
  // can't enumerate the OTHER services to recreate them individually — but we
  // must not let a plain up rebuild the managed minecraft container from the
  // stale .env (which would silently revert the applied loadout). Protect
  // minecraft, then bring the rest up WITHOUT recreating anything. This is
  // near-unreachable in practice (a broken project usually fails the up too);
  // failing safe — loadout preserved, deploy possibly incomplete — beats a
  // destructive revert. admin-rpc's server-config reconciler heals any revert
  // that still slips through, so this is defense in depth, not the sole guard.
  if (!opts.services) {
    return {
      commands: [
        composeArgs(
          ["up", "-d", "--no-recreate", MINECRAFT_SERVICE],
          opts.composeOptions,
        ),
        composeArgs(["up", "-d", "--no-recreate"], opts.composeOptions),
      ],
      preservedMinecraft: true,
      servicesUnknown: true,
    };
  }

  // Managed, but minecraft isn't a service in this project's compose files
  // (an odd config). Compose then treats the standalone container as an
  // orphan and won't recreate it on a plain up (we never pass
  // --remove-orphans), so a plain up of the real services is safe.
  if (!opts.services.includes(MINECRAFT_SERVICE)) return plain;

  const others = opts.services.filter((s) => s !== MINECRAFT_SERVICE);
  return {
    commands: [
      composeArgs(
        ["up", "-d", "--no-recreate", MINECRAFT_SERVICE],
        opts.composeOptions,
      ),
      ...(others.length > 0
        ? [
            composeArgs(
              ["up", "-d", ...force, "--no-deps", ...others],
              opts.composeOptions,
            ),
          ]
        : []),
    ],
    preservedMinecraft: true,
  };
}

/** Service names defined by the project's compose file set, or null. */
export async function listComposeServices(
  dir: string,
  composeOptions: ComposeArgsOptions,
  runner: ComposeRunner = run,
): Promise<string[] | null> {
  const result = await runner(
    "docker",
    composeArgs(["config", "--services"], composeOptions),
    { cwd: dir, quiet: true },
  );
  if (result.code !== 0) return null;
  const services = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return services.length > 0 ? services : null;
}

/** True when `containerName` exists and carries the Beacon-managed label. */
export async function isMinecraftBeaconManaged(
  containerName: string,
  runner: ComposeRunner = run,
): Promise<boolean> {
  const result = await runner(
    "docker",
    ["inspect", "--format", "{{json .Config.Labels}}", containerName],
    { quiet: true },
  );
  if (result.code !== 0) return false; // absent container = compose owns it
  try {
    const labels = JSON.parse(result.stdout.trim()) as
      | Record<string, string>
      | null;
    return isBeaconManagedContainer(labels);
  } catch {
    return false;
  }
}

/** Resolve the plan for this project (inspect the container + service list). */
export async function composeUpPlanFor(opts: {
  dir: string;
  composeOptions: ComposeArgsOptions;
  /** From the project `.env` (MINECRAFT_CONTAINER), defaulting to "minecraft". */
  containerName?: string;
  forceRecreate?: boolean;
  runner?: ComposeRunner;
}): Promise<ComposeUpPlan> {
  const runner = opts.runner ?? run;
  const containerName = opts.containerName?.trim() || MINECRAFT_SERVICE;
  const managed = await isMinecraftBeaconManaged(containerName, runner);
  const services = managed
    ? await listComposeServices(opts.dir, opts.composeOptions, runner)
    : null;
  return planComposeUp({
    composeOptions: opts.composeOptions,
    services,
    minecraftManaged: managed,
    forceRecreate: opts.forceRecreate,
  });
}

/** Run the planned `up` commands in order; stops at the first failure. */
export async function composeUpPreservingMinecraft(opts: {
  dir: string;
  composeOptions: ComposeArgsOptions;
  containerName?: string;
  forceRecreate?: boolean;
  quiet?: boolean;
  /** Per-command deadline; a wedged `up` must not hang the deploy forever. */
  timeoutMs?: number;
  runner?: ComposeRunner;
}): Promise<
  CommandResult & { preservedMinecraft: boolean; servicesUnknown: boolean }
> {
  const runner = opts.runner ?? run;
  const plan = await composeUpPlanFor(opts);
  const servicesUnknown = plan.servicesUnknown ?? false;
  let stdout = "";
  let stderr = "";
  for (const args of plan.commands) {
    const result = await runner("docker", args, {
      cwd: opts.dir,
      quiet: opts.quiet,
      timeoutMs: opts.timeoutMs,
    });
    stdout += result.stdout;
    stderr += result.stderr;
    if (result.code !== 0) {
      return {
        code: result.code,
        stdout,
        stderr,
        preservedMinecraft: plan.preservedMinecraft,
        servicesUnknown,
      };
    }
  }
  return {
    code: 0,
    stdout,
    stderr,
    preservedMinecraft: plan.preservedMinecraft,
    servicesUnknown,
  };
}

import os from "node:os";
import path from "node:path";
import { ansi, frame } from "./ansi.js";
import { isCustomDomainProfile, isSharedIngressProfile, VALID_INGRESS_PROFILES } from "./env.js";
import {
  adminRpcMemoryLimit,
  beaconFootprintMiB,
  DEFAULT_MAP_RENDER_MEMORY,
  minecraftMemoryLimit,
} from "./memory.js";
import { composeUpPreservingMinecraft, listComposeServices } from "./compose-up.js";
import { commandExists, firstLine, run, sleep } from "./exec.js";
import { ensureIngressNetwork, legacyCustomDomainBeacons, syncIngress } from "./ingress.js";
import { isPortAvailable } from "./ports.js";
import {
  composeArgs,
  composeOptionsFromEnv,
  inspectProject,
  projectComposeOptions,
  readProjectEnv,
  writeProjectEnvValue,
} from "./project.js";
import { cliInstallDir } from "./self-update.js";
import { getProjectServicesStatus, getProjectStatus, type ProjectStatus } from "./status.js";
import type { UpgradeReporter } from "./upgrade-status.js";
import { isReleaseBuild } from "./version.js";

export type DeployOptions = {
  dir: string;
  wait: boolean;
  waitTimeoutMs: number;
  // Set by the web-upgrade helper to mirror phase transitions to the UI.
  reporter?: UpgradeReporter;
};

export type PreflightCheck = {
  name: string;
  ok: boolean;
  fix: string;
};

// 10s, not 5: each tick spawns docker/compose processes, which is real load
// on a 1–2 vCPU host that is mid-upgrade.
const defaultWaitIntervalMs = 10_000;

// Deadlines so a stalled docker can never wedge a deploy (and, via the
// upgrade path, hold the upgrade lock) forever.
const PULL_TIMEOUT_MS = 10 * 60 * 1000;
const UP_TIMEOUT_MS = 10 * 60 * 1000;

// Keep dockerd's layer decompression (which runs on the host, outside any
// cgroup) from spiking CPU/RAM/IO with every image at once.
const PULL_PARALLELISM = 2;

/**
 * Services in the release overlay — the images a Beacon upgrade/deploy is
 * actually delivering. Everything else (minecraft, tailscale, caddy) runs
 * mutable upstream tags: re-pulling those mid-deploy can silently refresh the
 * tag and make compose recreate the Minecraft container — kicking players —
 * as a side effect of a web-app update. Upstream images still arrive when
 * genuinely missing (`up -d` pulls absent images), just never re-resolved by
 * a deploy.
 */
export const RELEASE_IMAGE_SERVICES = ["admin-rpc", "web", "atlas"] as const;

/**
 * Which services `deployBeacon` should explicitly pull: the release-overlay
 * services that exist in this project's compose config (profiles can disable
 * some, e.g. atlas). A null service list (config failed) falls back to the
 * always-present core pair rather than blocking the deploy.
 */
export function planPullServices(services: readonly string[] | null): string[] {
  if (!services) return ["admin-rpc", "web"];
  return RELEASE_IMAGE_SERVICES.filter((s) => services.includes(s));
}

export function shouldSyncSharedIngress(
  composeOptions: { sharedIngress?: boolean },
  env: Partial<Pick<NodeJS.ProcessEnv, "BEACON_UPGRADE_STATUS_FILE">> = process.env,
): boolean {
  // The web-upgrade helper runs in a throwaway container with container-local
  // HOME/XDG paths. It can recreate this beacon via the mounted project dir,
  // but it must not rewrite or stop the host's shared ingress project.
  return composeOptions.sharedIngress === true && env.BEACON_UPGRADE_STATUS_FILE == null;
}

export async function deployBeacon(opts: DeployOptions) {
  const preflight = await runPreflight(opts.dir);
  printPreflight(preflight);
  if (preflight.some((check) => !check.ok)) return 1;

  // Record the host project root so admin-rpc can mount it into the upgrade
  // helper. Refreshed every deploy so it tracks a moved install.
  await writeProjectEnvValue(opts.dir, "BEACON_PROJECT_DIR", path.resolve(opts.dir));

  // Record the CLI install dir so the web-upgrade helper can update the host
  // binary after deploying the new stack. Only on the interactive host path:
  // the helper is also a release build, but its cliInstallDir() resolves to
  // the container's /app — writing that would clobber the real host path.
  const isHelper = process.env.BEACON_UPGRADE_STATUS_FILE != null;
  if (isReleaseBuild() && !isHelper) {
    await writeProjectEnvValue(opts.dir, "BEACON_CLI_INSTALL_DIR", cliInstallDir());
  }

  const env = await readProjectEnv(opts.dir);

  // Keep the container memory limits in sync with the configured heap sizes so
  // a hand-edited MC_MEMORY / MAP_RENDER_MEMORY never leaves a stale (and
  // possibly too-tight, OOM-killing) limit behind.
  await syncMemoryLimits(opts.dir, env);

  const composeOptions = composeOptionsFromEnv(env);

  // Shared ingress: ensure the Docker network and ingress container are ready
  // before compose commands reference the external network.
  if (composeOptions.sharedIngress) {
    await ensureIngressNetwork();
  }

  opts.reporter?.phase("pulling", "Pulling release images…");
  const pullServices = planPullServices(
    await listComposeServices(opts.dir, composeOptions),
  );
  const pull = await run(
    "docker",
    composeArgs(
      ["--parallel", String(PULL_PARALLELISM), "pull", ...pullServices],
      composeOptions,
    ),
    { cwd: opts.dir, timeoutMs: PULL_TIMEOUT_MS },
  );
  if (pull.code !== 0) {
    if (pull.timedOut) console.error(ansi.red("Image pull timed out."));
    return pull.code;
  }

  opts.reporter?.phase("recreating", "Recreating services…");
  // A Beacon-managed minecraft container (one the dashboard has recreated to
  // apply a loadout) is excluded from compose recreation: a plain `up -d`
  // would rebuild it from `.env` and silently revert the applied loadout.
  const up = await composeUpPreservingMinecraft({
    dir: opts.dir,
    composeOptions,
    containerName: env.get("MINECRAFT_CONTAINER"),
    timeoutMs: UP_TIMEOUT_MS,
  });
  if (up.code !== 0) {
    await printDeployFailure(await getProjectStatus(opts.dir), opts.dir);
    return up.code;
  }
  if (up.preservedMinecraft) {
    const note =
      "Minecraft container preserved (Beacon-managed): server loader/version stay as applied from the dashboard.";
    if (opts.reporter?.active) opts.reporter.phase("recreating", note);
    else console.log(ansi.dim(note));
  }
  if (up.servicesUnknown) {
    const warn =
      "Could not read the compose service list; brought the stack up without recreating any service to protect the managed Minecraft container. New images may not have been applied — re-run `beacon deploy` once `docker compose config` works.";
    if (opts.reporter?.active) opts.reporter.phase("recreating", warn);
    else console.log(ansi.yellow(warn));
  }

  // Shared ingress: regenerate Caddyfile and reload after the beacon is up.
  // A throw here (e.g. beacon-ingress can't bind 80/443 because a legacy
  // per-stack beacon holds them) means the dashboard is unreachable even though
  // the stack is up — surface it as a clean failure instead of a stack trace.
  if (shouldSyncSharedIngress(composeOptions)) {
    const fallbackAcmeEmail = env.get("BEACON_ACME_EMAIL")?.trim() ?? "";
    try {
      await syncIngress({ fallbackAcmeEmail });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.log(frame("Shared ingress failed to start", [
        `${ansi.red("fail")} ${message}`,
        "",
        `${ansi.bold("Check")} another custom-domain beacon may own 80/443 — run \`beacon ingress migrate\` on it.`,
        `${ansi.bold("Logs")} beacon ingress logs`,
      ]));
      return 1;
    }
  }

  if (!opts.wait) {
    printHandoff(opts.dir, null);
    return 0;
  }

  opts.reporter?.phase("waiting", "Waiting for the new stack to become healthy…");
  const status = await waitForReady(opts.dir, opts.waitTimeoutMs, defaultWaitIntervalMs);
  if (!status.ok) {
    await printDeployFailure(status, opts.dir);
    return 1;
  }

  printHandoff(opts.dir, status);
  return 0;
}

/**
 * Whether a beacon's OWN stack binds host 80/443 — true only for the legacy
 * per-stack custom-domain mode (its bundled `caddy` service). Shared-ingress
 * beacons bind nothing on 80/443; the standalone `beacon-ingress` container
 * owns those ports for the whole fleet, so they must not run the port
 * self-check (doing so flags `beacon-ingress` as a bogus conflict).
 */
export function bindsHostHttpPorts(env: ReadonlyMap<string, string>): boolean {
  return isCustomDomainProfile(env) && !isSharedIngressProfile(env);
}

export async function runPreflight(dir: string): Promise<PreflightCheck[]> {
  const checks: PreflightCheck[] = [];
  const project = await inspectProject(dir);
  const hasDocker = await commandExists("docker");

  checks.push({
    name: "Docker CLI",
    ok: hasDocker,
    fix: "Install Docker Engine before booting Beacon.",
  });

  checks.push({
    name: "Compose file",
    ok: project.hasCompose,
    fix: "Run `beacon` in this directory to configure and deploy it.",
  });

  checks.push({
    name: "Release overlay",
    ok: project.hasReleaseOverlay,
    fix: "Run `beacon` in this directory to configure and deploy it.",
  });

  checks.push({
    name: ".env required values",
    ok: project.missingEnv.length === 0,
    fix: `Set ${project.missingEnv.join(", ")} in ${project.envPath}.`,
  });

  // A beacon whose own configured limits already exceed host RAM will OOM-kill
  // the host the moment its containers commit memory. Catch that here; the
  // fleet-wide over-commit warning (several beacons that each fit but don't fit
  // together) lives in the `up` path since it depends on the full fleet.
  const footprintMiB = beaconFootprintMiB(project.env);
  const hostMiB = os.totalmem() / (1024 * 1024);
  checks.push({
    name: "Memory fits host",
    ok: footprintMiB <= hostMiB,
    fix:
      `This beacon is configured to use up to ~${formatGiB(footprintMiB)} but the host has ` +
      `~${formatGiB(hostMiB)}. Lower MC_MEMORY (and MAP_RENDER_MEMORY) in ${project.envPath}.`,
  });

  if (hasDocker) {
    const compose = await run("docker", ["compose", "version"], { quiet: true });
    checks.push({
      name: "Docker Compose v2",
      ok: compose.code === 0,
      fix: "Install Docker Compose v2.",
    });

    const daemon = await run("docker", ["info"], { quiet: true });
    checks.push({
      name: "Docker daemon",
      ok: daemon.code === 0,
      fix: firstLine(daemon.stderr || daemon.stdout) || "Start Docker before running `beacon up`.",
    });
  }

  checks.push({
    name: "Ingress mode",
    ok: validIngress(project.env),
    fix: `Set COMPOSE_PROFILES to one of: ${VALID_INGRESS_PROFILES.join(", ")}.`,
  });

  if (hasDocker) {
    const projectName = project.env.get("COMPOSE_PROJECT_NAME")?.trim() || "";

    // Minecraft host port
    const mcPort = Number(project.env.get("MC_HOST_PORT")) || 25565;
    const mcAvailable = await isPortAvailable(mcPort).catch(() => false);
    if (!mcAvailable) {
      const holder = await foreignPortHolder(mcPort, projectName);
      if (holder) {
        checks.push({
          name: `MC port ${mcPort}`,
          ok: false,
          fix:
            `Port ${mcPort} is already bound by container "${holder}". ` +
            `Set MC_HOST_PORT to a free port in .env (e.g. ${mcPort + 1}).`,
        });
      }
    }

    // Caddy ports. Only the LEGACY per-stack custom-domain mode binds host
    // 80/443 directly (its own `caddy` service). Shared-ingress beacons publish
    // nothing on 80/443 themselves — the standalone `beacon-ingress` container
    // owns those ports on behalf of every shared beacon, so finding it there is
    // expected, not a conflict.
    if (isCustomDomainProfile(project.env)) {
      if (!bindsHostHttpPorts(project.env)) {
        // The only real 80/443 hazard for a shared beacon is a still-present
        // legacy per-stack beacon fighting the shared ingress for the ports.
        const legacy = await legacyCustomDomainBeacons(dir);
        if (legacy.length > 0) {
          checks.push({
            name: "Ingress coexistence",
            ok: false,
            fix:
              `Beacon(s) ${legacy.join(", ")} still run a per-stack Caddy that owns ` +
              "80/443 and collides with the shared ingress. Migrate each with " +
              "`beacon ingress migrate --dir <path>` so every custom-domain beacon " +
              "shares one ingress.",
          });
        }
      } else {
        const httpPort = Number(project.env.get("BEACON_HTTP_PORT")) || 80;
        const httpsPort = Number(project.env.get("BEACON_HTTPS_PORT")) || 443;

        for (const port of [httpPort, httpsPort]) {
          const available = await isPortAvailable(port).catch(() => false);
          if (!available) {
            const holder = await foreignPortHolder(port, projectName);
            if (holder) {
              checks.push({
                name: `Port ${port} free`,
                ok: false,
                fix:
                  `Port ${port} is already bound by container "${holder}". ` +
                  "A per-stack custom-domain beacon needs sole ownership of 80/443. " +
                  "Migrate this beacon to the shared ingress with `beacon ingress migrate` " +
                  "so it can coexist with other custom-domain beacons, or set " +
                  "BEACON_HTTP_PORT / BEACON_HTTPS_PORT and front it externally.",
              });
            }
          }
        }
      }
    }
  }

  return checks;
}

/**
 * Recompute the container memory limits from the current heap sizes and persist
 * them to .env. Idempotent: a value that already matches is left untouched so
 * we don't churn the file on every deploy.
 */
export async function syncMemoryLimits(dir: string, env: ReadonlyMap<string, string>): Promise<void> {
  const mcLimit = minecraftMemoryLimit(env.get("MC_MEMORY")?.trim() || "4G");
  const renderHeap = resolveMapRenderMemory(env);
  const adminLimit = adminRpcMemoryLimit(renderHeap);

  if (env.get("MC_MEMORY_LIMIT")?.trim() !== mcLimit) {
    await writeProjectEnvValue(dir, "MC_MEMORY_LIMIT", mcLimit);
  }
  if (env.get("ADMIN_RPC_MEMORY_LIMIT")?.trim() !== adminLimit) {
    await writeProjectEnvValue(dir, "ADMIN_RPC_MEMORY_LIMIT", adminLimit);
  }
}

export function resolveMapRenderMemory(env: ReadonlyMap<string, string>): string {
  const current = env.get("MAP_RENDER_MEMORY")?.trim();
  if (current) return current;
  // Preserve pre-rename overrides without keeping the retired renderer's name
  // in the Vantage-only codebase. There was only one historical sibling key.
  const legacy = [...env.entries()].find(
    ([key, value]) =>
      key !== "MAP_RENDER_MEMORY" &&
      key.endsWith("_RENDER_MEMORY") &&
      value.trim().length > 0,
  );
  return legacy?.[1].trim() || DEFAULT_MAP_RENDER_MEMORY;
}

/** Format a MiB count as a friendly `~N.NG` string for operator-facing messages. */
export function formatGiB(mib: number): string {
  return `${(mib / 1024).toFixed(1)}G`;
}

/**
 * Lines warning that the fleet's configured memory over-commits the host, or
 * null when it fits. Non-blocking: `beacon up` (no --dir) starts every beacon
 * at once, so an aggregate that exceeds host RAM is the multi-beacon crash
 * waiting to happen — but stopped/idle beacons may never run together, so we
 * warn rather than block.
 */
export function fleetMemoryWarning(
  beacons: { name: string; footprintMiB: number }[],
  hostMiB: number,
): string[] | null {
  const totalMiB = beacons.reduce((sum, b) => sum + b.footprintMiB, 0);
  if (beacons.length < 2 || totalMiB <= hostMiB * 0.9) return null;
  return [
    `${ansi.yellow("warn")} ${beacons.length} beacons are configured to use up to ` +
      `~${formatGiB(totalMiB)} combined, but the host has ~${formatGiB(hostMiB)}.`,
    "Starting them all can over-commit RAM and crash the host (the OOM killer",
    "may take down unrelated processes). Lower MC_MEMORY on one or more beacons,",
    "run fewer at once (`beacon up --dir <path>`), or move to a larger host.",
    "",
    ...beacons.map((b) => `${ansi.dim("·")} ${b.name}: ~${formatGiB(b.footprintMiB)}`),
  ];
}

export async function waitForReady(dir: string, timeoutMs: number, intervalMs = defaultWaitIntervalMs): Promise<ProjectStatus> {
  const startedAt = Date.now();
  console.log(ansi.dim(`Waiting for hosted beacon readiness for up to ${Math.ceil(timeoutMs / 1000)}s.`));

  // Each tick checks only compose state + container healthchecks. The exec
  // probes run once a tick reports the services healthy — they spawn fresh
  // Node processes inside memory-limited containers, so hammering them every
  // few seconds adds load (and OOM risk) exactly when the host is busiest.
  let last: ProjectStatus = await getProjectServicesStatus(dir);
  if (last.ok) {
    last = await getProjectStatus(dir);
    if (last.ok) return last;
  }

  while (Date.now() - startedAt < timeoutMs) {
    process.stdout.write(ansi.dim("."));
    await sleep(intervalMs);
    const services = await getProjectServicesStatus(dir);
    if (!services.ok) {
      last = services;
      continue;
    }
    last = await getProjectStatus(dir);
    if (last.ok) break;
  }

  if (!last.ok) process.stdout.write("\n");
  return last;
}

export function deploySuccessLines(
  dir: string,
  env: ReadonlyMap<string, string>,
  claimUrl: string | null = null,
) {
  const appUrl = env.get("PUBLIC_APP_URL")?.trim();
  return [
    `${ansi.bold("Directory")} ${dir}`,
    ...(appUrl ? [`${ansi.bold("App")} ${appUrl}`, `${ansi.bold("Admin")} ${new URL("/admin", ensureTrailingSlash(appUrl)).toString()}`] : []),
    ...(claimUrl ? [`${ansi.bold("Claim admin")} ${claimUrl}`] : []),
    `${ansi.bold("Next")} beacon admin --dir ${dir}`,
    `${ansi.bold("Firewall")} beacon firewall --dir ${dir}`,
    `${ansi.bold("Status")} beacon status --dir ${dir}`,
    `${ansi.bold("Logs")} beacon logs minecraft --dir ${dir}`,
    `${ansi.bold("Data")} ${dir}/data`,
    `${ansi.bold("Backups")} ${dir}/backups`,
  ];
}

export function parseAdminClaimUrl(logs: string, appUrl?: string): string | null {
  const matches = logs.match(/https?:\/\/\S+\/claim\?token=[A-Za-z0-9_-]+|\/claim\?token=[A-Za-z0-9_-]+/g);
  const claimUrl = matches?.at(-1) ?? null;
  if (!claimUrl || claimUrl.startsWith("http://") || claimUrl.startsWith("https://")) return claimUrl;
  if (!appUrl?.trim()) return claimUrl;
  return new URL(claimUrl, ensureTrailingSlash(appUrl.trim())).toString();
}

export async function readAdminClaimUrl(dir: string): Promise<string | null> {
  let env: Map<string, string>;
  try {
    env = await readProjectEnv(dir);
  } catch {
    env = new Map<string, string>();
  }
  const composeOptions = await projectComposeOptions(dir);
  if (composeOptions.sharedIngress) await ensureIngressNetwork();
  const logs = await run(
    "docker",
    composeArgs(["logs", "--no-color", "--tail", "200", "admin-rpc"], composeOptions),
    { cwd: dir, quiet: true },
  );
  if (logs.code !== 0) return null;
  const appUrl = env.get("PUBLIC_APP_URL")?.trim();
  return parseAdminClaimUrl(`${logs.stdout}\n${logs.stderr}`, appUrl);
}

export function deployFailureLines(status: ProjectStatus, dir = ".") {
  const failedServices = status.services.filter((service) => !service.ok);
  const failedProbes = status.probes.filter((probe) => !probe.ok);
  return [
    ...failedServices.map((service) => `${ansi.red("fail")} ${ansi.bold(service.service)} ${service.state} / ${service.health} ${ansi.dim(service.detail)}`),
    ...failedProbes.map((probe) => `${ansi.red("fail")} ${ansi.bold(probe.name)} ${ansi.dim(probe.detail)}`),
    ...status.blockers.map((blocker) => `${ansi.red("fail")} ${blocker}`),
    "",
    ansi.bold("Next checks"),
    ...failureHints(status, dir),
  ];
}

export function diagnosticServiceNames(status: ProjectStatus): string[] {
  const names = new Set<string>();
  const activeFailures = status.services.filter(
    (service) =>
      !service.ok &&
      service.state !== "missing" &&
      service.state !== "created",
  );

  for (const service of activeFailures) names.add(service.service);

  for (const probe of status.probes.filter((item) => !item.ok)) {
    if (probe.name === "Admin RPC") names.add("admin-rpc");
    if (probe.name === "Minecraft status") {
      names.add("admin-rpc");
      names.add("minecraft");
    }
    if (probe.name === "Web app") names.add("web");
  }

  if (names.size === 0) {
    for (const service of status.services.filter((item) => !item.ok)) {
      names.add(service.service);
    }
  }
  return Array.from(names);
}

export async function collectDeployDiagnostics(
  dir: string,
  knownStatus?: ProjectStatus,
): Promise<string[]> {
  const status = knownStatus ?? await getProjectStatus(dir);
  const lines = [
    "automatic diagnostics: service status",
    ...status.services.map(
      (service) =>
        `${service.ok ? "ok" : "fail"} ${service.service}: ${service.state}/${service.health} ${service.detail}`,
    ),
    ...status.probes
      .filter((probe) => !probe.ok)
      .map((probe) => `fail ${probe.name}: ${probe.detail}`),
  ];

  const composeOptions = await projectComposeOptions(dir);
  if (composeOptions.sharedIngress) await ensureIngressNetwork();
  for (const service of diagnosticServiceNames(status)) {
    const result = await run(
      "docker",
      composeArgs(["logs", "--no-color", "--tail", "30", service], composeOptions),
      { cwd: dir, quiet: true },
    );
    const output = `${result.stdout}\n${result.stderr}`
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter(Boolean)
      .slice(-30);

    lines.push("", `recent ${service} logs:`);
    lines.push(
      ...(output.length > 0
        ? output
        : [`(no logs available${result.code === 0 ? "" : `; docker compose logs exited ${result.code}`})`]),
    );
  }

  return lines;
}

function printPreflight(checks: PreflightCheck[]) {
  const lines = checks.map((check) => {
    const mark = check.ok ? ansi.green("ok") : ansi.red("fail");
    return `${mark.padEnd(12)} ${ansi.bold(check.name)}${check.ok ? "" : ` ${ansi.dim(check.fix)}`}`;
  });
  console.log(frame("Beacon deploy preflight", lines));
}

async function printDeployFailure(status: ProjectStatus, dir: string) {
  const diagnostics = await collectDeployDiagnostics(dir, status);
  console.log(
    frame(
      "Beacon did not become ready",
      [...deployFailureLines(status, dir), "", ...diagnostics],
    ),
  );
}

async function printHandoff(dir: string, status: ProjectStatus | null) {
  let env = new Map<string, string>();
  try {
    env = await readProjectEnv(dir);
  } catch {
    env = new Map<string, string>();
  }

  const claimUrl = await readAdminClaimUrl(dir);
  const title = status == null ? "Beacon started" : status.ok ? "Beacon is ready" : "Beacon deploy incomplete";
  console.log(frame(title, deploySuccessLines(dir, env, claimUrl)));
}

function failureHints(status: ProjectStatus, dir: string) {
  const hints = new Set<string>([runHint(`beacon status --dir ${dir}`)]);
  for (const service of status.services.filter((item) => !item.ok)) {
    addServiceHints(hints, service.service, dir);
  }
  for (const probe of status.probes.filter((item) => !item.ok)) {
    addProbeHints(hints, probe.name, dir);
  }
  return Array.from(hints);
}

function addServiceHints(hints: Set<string>, service: string, dir: string) {
  hints.add(runHint(`beacon logs ${service} --dir ${dir}`));
  if (service === "tailscale") hints.add(checkHint("TS_AUTHKEY in .env and Tailscale key expiry."));
  if (service === "caddy") hints.add(checkHint("BEACON_DOMAIN DNS plus inbound TCP 80 and 443."));
  if (service === "minecraft") hints.add(checkHint("First Minecraft boot can take 30-90s while the world is generated."));
  if (service === "admin-rpc") hints.add(checkHint("Docker socket mount and ADMIN_RPC_TOKEN / MC_RCON_PASSWORD."));
  if (service === "web") hints.add(checkHint("PUBLIC_APP_URL, BEACON_SESSION_SECRET, and BEACON_AUTH_ISSUER."));
}

function addProbeHints(hints: Set<string>, probe: string, dir: string) {
  if (probe === "Admin RPC") hints.add(runHint(`beacon logs admin-rpc --dir ${dir}`));
  if (probe === "Minecraft status") {
    hints.add(runHint(`beacon logs minecraft --dir ${dir}`));
    hints.add(runHint(`beacon logs admin-rpc --dir ${dir}`));
  }
  if (probe === "Web app") hints.add(runHint(`beacon logs web --dir ${dir}`));
}

function runHint(command: string) {
  return `${ansi.bold("Run")} ${command}`;
}

function checkHint(message: string) {
  return `${ansi.bold("Check")} ${message}`;
}

function validIngress(env: ReadonlyMap<string, string>) {
  const profiles = (env.get("COMPOSE_PROFILES") ?? "").split(",").map((profile) => profile.trim()).filter(Boolean);
  return profiles.length === 1 && (VALID_INGRESS_PROFILES as readonly string[]).includes(profiles[0]!);
}

/**
 * Returns the name of a container from a DIFFERENT compose project that is
 * publishing the given host port, or null if the port is held by this project
 * (safe on redeploy) or by a non-Docker process.
 */
async function foreignPortHolder(
  port: number,
  ownProject: string,
): Promise<string | null> {
  const result = await run(
    "docker",
    ["ps", "--filter", `publish=${port}`, "--format", "{{.Names}}\t{{.Labels}}"],
    { quiet: true },
  );
  if (result.code !== 0 || !result.stdout.trim()) return null;
  for (const line of result.stdout.trim().split("\n")) {
    const [name, labels] = line.split("\t");
    if (!name) continue;
    const projectLabel =
      labels?.match(/com\.docker\.compose\.project=([^,]+)/)?.[1] ?? "";
    if (ownProject && projectLabel === ownProject) continue;
    return name;
  }
  return null;
}

function ensureTrailingSlash(value: string) {
  return value.endsWith("/") ? value : `${value}/`;
}

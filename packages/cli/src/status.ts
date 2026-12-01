import os from "node:os";
import { ansi, frame } from "./ansi.js";
import { commandExists, firstLine, run } from "./exec.js";
import { ensureIngressNetwork } from "./ingress.js";
import { composeArgs, inspectProject, projectComposeOptions, type ComposeArgsOptions } from "./project.js";

export type ComposeService = {
  service: string;
  name: string;
  state: string;
  health: string;
  status: string;
};

export type ServiceReport = {
  service: string;
  ok: boolean;
  state: string;
  health: string;
  detail: string;
};

export type ProbeReport = {
  name: string;
  ok: boolean;
  detail: string;
};

export type ProjectStatus = {
  ok: boolean;
  services: ServiceReport[];
  probes: ProbeReport[];
  blockers: string[];
};

const baseServices = ["minecraft", "admin-rpc", "web"] as const;

export async function printProjectStatus(dir: string, opts: { json?: boolean } = {}) {
  const status = await getProjectStatus(dir);
  if (opts.json) {
    console.log(JSON.stringify(status, null, 2));
    return status.ok ? 0 : 1;
  }

  const lines = [
    `${ansi.bold("Host")} ${os.platform()} ${os.release()}`,
    "",
    ansi.bold("Services"),
    ...status.services.map(formatService),
    "",
    ansi.bold("Probes"),
    ...(status.probes.length > 0 ? status.probes.map(formatProbe) : [ansi.dim("skipped until project inspection passes")]),
    ...(status.blockers.length > 0 ? ["", ansi.bold("Fix"), ...status.blockers.map((line) => `${ansi.red("fail")} ${truncate(line)}`)] : []),
  ];

  console.log(frame("Beacon status", lines));
  return status.ok ? 0 : 1;
}

export async function getProjectStatus(dir: string): Promise<ProjectStatus> {
  return projectStatusCore(dir, { probes: true });
}

/**
 * Service-level status only (compose state + container healthchecks), without
 * the exec probes. The deploy wait loop polls THIS: each exec probe boots a
 * fresh Node inside a memory-limited container, so probing every few seconds
 * during an upgrade both loads a host that is already under pull/recreate
 * pressure and can itself OOM the container it probes. The compose
 * healthchecks cover liveness; the probes run once, at the end, as the final
 * gate (see {@link waitForReady}).
 */
export async function getProjectServicesStatus(dir: string): Promise<ProjectStatus> {
  return projectStatusCore(dir, { probes: false });
}

async function projectStatusCore(
  dir: string,
  opts: { probes: boolean },
): Promise<ProjectStatus> {
  const blockers: string[] = [];
  const project = await inspectProject(dir);

  if (!(await commandExists("docker"))) {
    return {
      ok: false,
      services: requiredServiceReports([], ingressService(project.env)),
      probes: [],
      blockers: ["Install Docker Engine before checking Beacon runtime health."],
    };
  }

  if (!project.hasCompose || !project.hasReleaseOverlay) {
    blockers.push("Run `beacon` in this directory to configure and deploy it; compose files are missing.");
  }

  if (project.missingEnv.length > 0) {
    blockers.push(`Set ${project.missingEnv.join(", ")} in ${project.envPath}.`);
  }

  const composeOptions = await projectComposeOptions(dir);
  if (composeOptions.sharedIngress) await ensureIngressNetwork();
  const compose = await composeServices(dir, composeOptions);
  if (compose.error) {
    blockers.push(`Docker Compose cannot inspect this project: ${compose.error}`);
  }

  const reports = requiredServiceReports(compose.services, ingressService(project.env));
  const probes =
    opts.probes && blockers.length === 0
      ? await runtimeProbes(dir, composeOptions)
      : [];
  const ok =
    blockers.length === 0 &&
    reports.every((service) => service.ok) &&
    probes.every((probe) => probe.ok);

  return { ok, services: reports, probes, blockers };
}

export function parseComposePsJson(input: string): ComposeService[] {
  const trimmed = input.trim();
  if (trimmed.length === 0) return [];

  const records: unknown[] = trimmed.startsWith("[")
    ? JSON.parse(trimmed)
    : trimmed.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));

  return records.map((record) => {
    const item = record as Record<string, unknown>;
    return {
      service: stringField(item.Service) || stringField(item.Name) || "unknown",
      name: stringField(item.Name) || stringField(item.Names) || stringField(item.Service) || "unknown",
      state: stringField(item.State) || "unknown",
      health: stringField(item.Health) || "none",
      status: stringField(item.Status) || "",
    };
  });
}

export function requiredServiceReports(services: ComposeService[], ingress: string | null): ServiceReport[] {
  const byService = new Map(services.map((service) => [service.service, service]));
  const required = ingress ? [...baseServices, ingress] : baseServices;
  return required.map((name) => serviceReport(name, byService.get(name)));
}

// Status reads are control-plane calls; if docker stalls we want a failed
// tick (the caller polls again), never a hung status check.
const STATUS_COMMAND_TIMEOUT_MS = 30_000;

async function composeServices(dir: string, options: ComposeArgsOptions): Promise<{ services: ComposeService[]; error?: string }> {
  const result = await run("docker", composeArgs(["ps", "--format", "json"], options), {
    cwd: dir,
    quiet: true,
    timeoutMs: STATUS_COMMAND_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    return { services: [], error: firstLine(result.stderr || result.stdout) || "docker compose ps failed" };
  }
  try {
    return { services: parseComposePsJson(result.stdout) };
  } catch {
    return { services: [], error: "docker compose returned unreadable JSON" };
  }
}

async function runtimeProbes(dir: string, options: ComposeArgsOptions): Promise<ProbeReport[]> {
  const [adminRpc, minecraft, web] = await Promise.all([
    probeExec(dir, "admin-rpc", "Admin RPC", "fetch('http://localhost:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))", options),
    probeExec(
      dir,
      "admin-rpc",
      "Minecraft status",
      "fetch('http://localhost:8080/server/status',{headers:{authorization:'Bearer '+process.env.ADMIN_RPC_TOKEN}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
      options,
    ),
    probeExec(dir, "web", "Web app", "fetch('http://localhost:3000/sign-in').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))", options),
  ]);

  return [adminRpc, minecraft, web];
}

async function probeExec(dir: string, service: string, name: string, script: string, options: ComposeArgsOptions): Promise<ProbeReport> {
  const result = await run("docker", composeArgs(["exec", "-T", service, "node", "-e", script], options), {
    cwd: dir,
    quiet: true,
    timeoutMs: STATUS_COMMAND_TIMEOUT_MS,
  });
  return {
    name,
    ok: result.code === 0,
    detail: result.code === 0 ? "reachable" : firstLine(result.stderr || result.stdout) || `${service} probe failed`,
  };
}

function ingressService(env: ReadonlyMap<string, string>): string | null {
  const profiles = (env.get("COMPOSE_PROFILES") ?? "").split(",").map((profile) => profile.trim());
  // Shared ingress: caddy runs externally, not in the beacon stack.
  if (profiles.includes("custom-domain-shared")) return null;
  if (profiles.includes("custom-domain")) return "caddy";
  if (profiles.includes("local")) return null;
  return "tailscale";
}

function serviceReport(service: string, item: ComposeService | undefined): ServiceReport {
  if (!item) {
    return {
      service,
      ok: false,
      state: "missing",
      health: "missing",
      detail: "not created",
    };
  }

  const running = item.state === "running";
  const healthKnown = item.health !== "none" && item.health !== "";
  const healthy = !healthKnown || item.health === "healthy";

  return {
    service,
    ok: running && healthy,
    state: item.state,
    health: item.health,
    detail: item.status || item.name,
  };
}

function formatService(report: ServiceReport) {
  const mark = report.ok ? ansi.green("ok") : ansi.red("fail");
  const health = report.health === "none" ? "no healthcheck" : report.health;
  return `${mark.padEnd(12)} ${ansi.bold(report.service)} ${report.state} / ${health} ${ansi.dim(truncate(report.detail))}`;
}

function formatProbe(report: ProbeReport) {
  const mark = report.ok ? ansi.green("ok") : ansi.red("fail");
  return `${mark.padEnd(12)} ${ansi.bold(report.name)} ${ansi.dim(truncate(report.detail))}`;
}

function stringField(value: unknown) {
  return typeof value === "string" ? value : "";
}

function truncate(value: string, max = 96) {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

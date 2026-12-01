import { run } from "./exec.js";
import { ensureIngressNetwork } from "./ingress.js";
import { composeArgs, inspectProject, projectComposeOptions } from "./project.js";
import { parseComposePsJson, type ComposeService } from "./status.js";

/** Reuses Rezi's `StatusType` vocabulary so it maps straight onto `ui.status`. */
export type HealthLevel = "online" | "offline" | "away" | "unknown";

/**
 * A cheap, coarse health snapshot for the dashboard header chips. It only
 * reads `docker compose ps`: the deep HTTP/RCON probes stay in the full
 * `beacon status` panel command.
 */
export type BeaconHealth = {
  /** Whether `dir` actually contains a generated beacon project. */
  isProject: boolean;
  /** Aggregate of the core services. */
  stack: HealthLevel;
  minecraft: HealthLevel;
  rpc: HealthLevel;
  web: HealthLevel;
  /** Epoch ms the snapshot was taken; `0` means "never polled". */
  checkedAt: number;
};

export const UNKNOWN_HEALTH: BeaconHealth = {
  isProject: false,
  stack: "unknown",
  minecraft: "unknown",
  rpc: "unknown",
  web: "unknown",
  checkedAt: 0,
};

export async function probeBeaconHealth(dir: string): Promise<BeaconHealth> {
  let isProject = false;
  try {
    isProject = (await inspectProject(dir)).hasCompose;
  } catch {
    isProject = false;
  }
  if (!isProject) {
    return { ...UNKNOWN_HEALTH, isProject: false, checkedAt: Date.now() };
  }

  const composeOptions = await projectComposeOptions(dir);
  if (composeOptions.sharedIngress) await ensureIngressNetwork();
  const result = await run("docker", composeArgs(["ps", "--format", "json"], composeOptions), {
    cwd: dir,
    quiet: true,
  });
  if (result.code !== 0) {
    return { ...UNKNOWN_HEALTH, isProject: true, stack: "offline", minecraft: "offline", rpc: "offline", web: "offline", checkedAt: Date.now() };
  }

  let services: ComposeService[] = [];
  try {
    services = parseComposePsJson(result.stdout);
  } catch {
    services = [];
  }

  const minecraft = serviceLevel(services, "minecraft");
  const rpc = serviceLevel(services, "admin-rpc");
  const web = serviceLevel(services, "web");
  return {
    isProject: true,
    stack: aggregate([minecraft, rpc, web]),
    minecraft,
    rpc,
    web,
    checkedAt: Date.now(),
  };
}

function serviceLevel(services: ComposeService[], name: string): HealthLevel {
  const service = services.find((entry) => entry.service === name);
  if (service == null) return "offline";

  const state = service.state.toLowerCase();
  const health = service.health.toLowerCase();
  if (state !== "running") return "offline";
  if (health === "unhealthy") return "away";
  if (health === "starting") return "away";
  return "online";
}

/** All online → online; all offline → offline; anything mixed → away. */
function aggregate(levels: HealthLevel[]): HealthLevel {
  if (levels.every((level) => level === "online")) return "online";
  if (levels.every((level) => level === "offline")) return "offline";
  return "away";
}

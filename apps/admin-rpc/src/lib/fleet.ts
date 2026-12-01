// Sibling-beacon discovery for multi-beacon hosts. Every beacon stack runs an
// `admin-rpc` compose service, so "compose projects with an admin-rpc
// container" ≈ "beacons on this host". The version comes from the image tag
// (release installs pin `<registry>/.../admin-rpc:<version>`), which the list
// API gives us without an inspect per container.
//
// This exists so the Updates page can make the multi-beacon reality EXPLICIT:
// which siblings exist, what they run, and that a web upgrade only moves THIS
// beacon — instead of operators discovering version skew by surprise.

import type { ContainerSummary, DockerClient } from "./docker.js";

const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";
const COMPOSE_SERVICE_LABEL = "com.docker.compose.service";
const ADMIN_RPC_SERVICE = "admin-rpc";

export type HostBeacon = {
  /** Compose project name — the beacon's identity on this host. */
  project: string;
  /** Pinned release parsed off the admin-rpc image tag; null when unknown. */
  version: string | null;
  running: boolean;
  /** True for the beacon answering the RPC. */
  self: boolean;
};

/** Pure: fold a container listing into one row per beacon (compose project). */
export function fleetFromContainers(
  containers: readonly ContainerSummary[],
  selfProject: string | null,
): HostBeacon[] {
  const byProject = new Map<string, { version: string | null; running: boolean }>();
  for (const container of containers) {
    if (container.labels[COMPOSE_SERVICE_LABEL] !== ADMIN_RPC_SERVICE) continue;
    const project = container.labels[COMPOSE_PROJECT_LABEL];
    if (!project) continue;
    const entry = {
      version: imageTag(container.image),
      running: container.state === "running",
    };
    const existing = byProject.get(project);
    // A stopped duplicate (e.g. a container awaiting reap next to its
    // replacement) must not mask the running one.
    if (!existing || (!existing.running && entry.running)) {
      byProject.set(project, entry);
    }
  }
  return [...byProject.entries()]
    .map(([project, entry]) => ({
      project,
      version: entry.version,
      running: entry.running,
      self: project === selfProject,
    }))
    .sort((a, b) => a.project.localeCompare(b.project));
}

/** Beacons on this host, including this one. Empty on any docker failure. */
export async function listHostBeacons(
  docker: DockerClient,
  selfProject: string | null,
): Promise<HostBeacon[]> {
  try {
    const containers = await docker.listContainers({
      all: true,
      labelFilters: [`${COMPOSE_SERVICE_LABEL}=${ADMIN_RPC_SERVICE}`],
    });
    return fleetFromContainers(containers, selfProject);
  } catch {
    return [];
  }
}

function imageTag(image: string): string | null {
  const colon = image.lastIndexOf(":");
  if (colon === -1 || colon < image.lastIndexOf("/")) return null;
  const tag = image.slice(colon + 1).trim();
  return tag || null;
}

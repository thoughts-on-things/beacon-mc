import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { inspectProject, readProjectEnv } from "./project.js";
import { normalizeInstanceName } from "./instance.js";
import { defaultProjectDir } from "./setup-model.js";

export type BeaconProjectRef = {
  dir: string;
  name: string;
};

type RegistryRecord = {
  dir: string;
  name?: string;
  addedAt?: string;
  lastUsedAt?: string;
};

type RegistryFile = {
  projects?: RegistryRecord[];
};

export function projectRegistryPath(): string {
  if (process.env.BEACON_REGISTRY_PATH?.trim()) return path.resolve(process.env.BEACON_REGISTRY_PATH.trim());
  const root = process.env.XDG_STATE_HOME?.trim() || path.join(homedir(), ".local", "state");
  return path.join(root, "beacon", "projects.json");
}

export async function rememberProject(dir: string, name?: string): Promise<void> {
  const resolved = path.resolve(dir);
  const now = new Date().toISOString();
  const registry = await readRegistry();
  const records = registry.projects ?? [];
  const existing = records.find((item) => path.resolve(item.dir) === resolved);
  if (existing) {
    existing.name = name || existing.name || (await displayNameForProject(resolved));
    existing.lastUsedAt = now;
  } else {
    records.push({
      dir: resolved,
      name: name || await displayNameForProject(resolved),
      addedAt: now,
      lastUsedAt: now,
    });
  }
  await writeRegistry({ projects: records });
}

export async function forgetProject(dir: string): Promise<void> {
  const resolved = path.resolve(dir);
  const registry = await readRegistry();
  const projects = (registry.projects ?? []).filter((item) => path.resolve(item.dir) !== resolved);
  await writeRegistry({ projects });
}

export async function listKnownProjects(seedDirs: string[] = []): Promise<BeaconProjectRef[]> {
  const registry = await readRegistry();
  const candidates = [
    ...seedDirs,
    defaultProjectDir(),
    ...(registry.projects ?? []).map((item) => item.dir),
  ];
  const seen = new Set<string>();
  const projects: BeaconProjectRef[] = [];

  for (const candidate of candidates) {
    const dir = path.resolve(candidate);
    // Dedup by real path so a symlinked entry — e.g. the default `~/.beacon`
    // left pointing at a relocated project by `beacon move` — isn't listed
    // (and acted on by every fleet command) twice.
    let key = dir;
    try {
      key = await realpath(dir);
    } catch {
      // Doesn't exist yet: key by the resolved path. looksLikeBeaconProject
      // rejects it below anyway.
    }
    if (seen.has(key)) continue;
    seen.add(key);
    if (!(await looksLikeBeaconProject(dir))) continue;
    projects.push({
      dir,
      name: await displayNameForProject(dir),
    });
  }

  projects.sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir));
  return projects;
}

/**
 * Normalized instance names already claimed by known beacons, excluding
 * `excludeDir` (the project currently being created, so re-runs on the same
 * directory don't collide with themselves). Used to keep each beacon's Docker
 * project / container / tailnet identity unique on a shared host.
 */
export async function usedInstanceNames(excludeDir?: string): Promise<Set<string>> {
  const exclude = excludeDir ? path.resolve(excludeDir) : null;
  const names = new Set<string>();
  for (const project of await listKnownProjects()) {
    if (exclude && path.resolve(project.dir) === exclude) continue;
    names.add(normalizeInstanceName(project.name));
  }
  return names;
}

async function looksLikeBeaconProject(dir: string): Promise<boolean> {
  try {
    const project = await inspectProject(dir);
    return project.hasCompose && project.hasReleaseOverlay;
  } catch {
    return false;
  }
}

async function displayNameForProject(dir: string): Promise<string> {
  try {
    const env = await readProjectEnv(dir);
    return (
      env.get("BEACON_INSTANCE")?.trim() ||
      env.get("COMPOSE_PROJECT_NAME")?.trim() ||
      path.basename(dir) ||
      dir
    );
  } catch {
    return path.basename(dir) || dir;
  }
}

async function readRegistry(): Promise<RegistryFile> {
  try {
    const parsed = JSON.parse(await readFile(projectRegistryPath(), "utf8")) as RegistryFile;
    return { projects: Array.isArray(parsed.projects) ? parsed.projects : [] };
  } catch {
    return { projects: [] };
  }
}

async function writeRegistry(registry: RegistryFile): Promise<void> {
  const file = projectRegistryPath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(registry, null, 2)}\n`);
}

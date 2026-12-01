import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEnvFile,
  defaultInitConfig,
  ingressModeFromEnv,
  isSharedIngressProfile,
  missingRequiredEnv,
  parseEnvFile,
  type InitConfig,
} from "./env.js";

export type InitProjectOptions = Partial<InitConfig> & {
  dir: string;
  force: boolean;
};

export type ProjectDoctor = {
  envPath: string;
  missingEnv: string[];
  hasCompose: boolean;
  hasReleaseOverlay: boolean;
  env: Map<string, string>;
};

/**
 * Generated static deployment templates. They are written verbatim at scaffold
 * time (Docker Compose substitutes `${VAR}` references in YAML at runtime), so
 * a deployed copy should be byte-identical to the bundled template for a given
 * CLI version. That lets us detect and heal drift
 * — an install scaffolded by an older CLI keeps its stale compose YAML even
 * after images are upgraded, so template changes (new services, new env wiring)
 * never reach it until we re-render. None of these hold secrets; `.env` does.
 */
export const GENERATED_TEMPLATE_FILES = [
  "docker-compose.yml",
  "docker-compose.release.yml",
  "docker-compose.ingress.yml",
  "docker-compose.local.yml",
  "docker-compose.tailscale-kernel.yml",
  "tailscale-serve.json",
  "Caddyfile",
  "minecraft-smart-sleep-entrypoint.sh",
] as const;

export async function initProject(opts: InitProjectOptions) {
  const config = mergeConfig(defaultInitConfig(), opts);
  const dir = path.resolve(opts.dir);

  await mkdir(dir, { recursive: true });

  for (const file of GENERATED_TEMPLATE_FILES) {
    const target = path.join(dir, file);
    const body = await readTemplate(file);
    await writeNewFile(target, body, opts.force);
  }

  await writeNewFile(path.join(dir, ".env"), createEnvFile(config), opts.force);
  await writeNewFile(path.join(dir, ".gitignore"), ["data/", "backups/", ".env", ""].join("\n"), opts.force);
  await writeNewFile(path.join(dir, "README.md"), projectReadme(), opts.force);

  return dir;
}

function mergeConfig(base: InitConfig, opts: Partial<InitConfig>): InitConfig {
  return Object.fromEntries(
    Object.entries(base).map(([key, value]) => {
      const override = opts[key as keyof InitConfig];
      return [key, override ?? value];
    }),
  ) as InitConfig;
}

export async function inspectProject(dir: string): Promise<ProjectDoctor> {
  const root = path.resolve(dir);
  const envPath = path.join(root, ".env");
  let env = new Map<string, string>();

  try {
    env = parseEnvFile(await readFile(envPath, "utf8"));
  } catch {
    env = new Map<string, string>();
  }

  return {
    envPath,
    missingEnv: missingRequiredEnv(env),
    hasCompose: await exists(path.join(root, "docker-compose.yml")),
    hasReleaseOverlay: await exists(path.join(root, "docker-compose.release.yml")),
    env,
  };
}

export async function readProjectEnv(dir: string) {
  const envPath = path.join(path.resolve(dir), ".env");
  return parseEnvFile(await readFile(envPath, "utf8"));
}

export async function writeProjectEnvValue(dir: string, key: string, value: string) {
  const envPath = path.join(path.resolve(dir), ".env");
  const input = await readFile(envPath, "utf8");
  const lines = input.split(/\r?\n/);
  let replaced = false;
  const next = lines.map((line) => {
    if (line.trimStart().startsWith("#")) return line;
    const equals = line.indexOf("=");
    if (equals === -1) return line;
    if (line.slice(0, equals).trim() !== key) return line;
    replaced = true;
    return `${key}=${value}`;
  });
  if (!replaced) {
    if (next.length > 0 && next[next.length - 1] !== "") next.push("");
    next.push(`${key}=${value}`);
  }
  await writeFile(envPath, next.join("\n"), { mode: 0o600 });
  // writeFile only applies `mode` when creating the file; an `.env` scaffolded
  // by an older CLI as 0o644 keeps its perms on overwrite, so re-assert 0o600
  // to heal it. `.env` carries the RCON password and bearer token.
  await chmod(envPath, 0o600);
}

export type ComposeArgsOptions = {
  sharedIngress?: boolean;
  overlays?: readonly string[];
};

/**
 * Build `docker compose` argv with the base file, the release overlay, and any
 * optional ingress/platform overlays resolved for the project (see
 * {@link projectOverlays}). Overlays are passed as `cwd`-relative `-f` paths.
 */
export function composeArgs(args: string[], opts: ComposeArgsOptions = {}) {
  const files = [
    "docker-compose.yml",
    "docker-compose.release.yml",
    ...(opts.sharedIngress ? ["docker-compose.ingress.yml"] : []),
    ...(opts.overlays ?? []),
  ];
  return ["compose", ...files.flatMap((file) => ["-f", file]), ...args];
}

export function projectOverlaysFromEnv(env: ReadonlyMap<string, string>): string[] {
  const mode = ingressModeFromEnv(env);
  if (mode === "local") return ["docker-compose.local.yml"];
  if (mode === "tailscale" && (env.get("TS_USERSPACE") ?? "").trim() !== "true") {
    return ["docker-compose.tailscale-kernel.yml"];
  }
  return [];
}

export function composeOptionsFromEnv(env: ReadonlyMap<string, string>): ComposeArgsOptions {
  return {
    sharedIngress: isSharedIngressProfile(env),
    overlays: projectOverlaysFromEnv(env),
  };
}

/**
 * Extra compose overlay files a project needs on top of the base + release set,
 * resolved from its `.env`:
 * - `local` mode → the web-port publisher (docker-compose.local.yml);
 * - `tailscale` mode with TS_USERSPACE ≠ "true" → the kernel-networking overlay
 *   (tun device + caps). The "≠ true" test means an absent key defaults to
 *   kernel, so existing Linux installs keep kernel mode through an upgrade; the
 *   CLI writes TS_USERSPACE=true on macOS/Windows so those skip it.
 *
 * Returns an empty list (so `composeArgs` is unchanged) when the `.env` is
 * missing or the mode needs no overlay — read failures degrade to the base file
 * set, never throw.
 */
export async function projectOverlays(dir: string): Promise<string[]> {
  try {
    return projectOverlaysFromEnv(await readProjectEnv(dir));
  } catch {
    return [];
  }
}

export async function projectComposeOptions(dir: string): Promise<ComposeArgsOptions> {
  try {
    return composeOptionsFromEnv(await readProjectEnv(dir));
  } catch {
    return {};
  }
}

/**
 * Generated files whose deployed copy no longer matches the bundled template —
 * i.e. the install was scaffolded by an older CLI and is missing template
 * changes. A missing file counts as drift so a sync restores it.
 */
export async function projectTemplateDrift(dir: string): Promise<string[]> {
  const root = path.resolve(dir);
  const drifted: string[] = [];
  for (const file of GENERATED_TEMPLATE_FILES) {
    const template = await readTemplate(file);
    if ((await readFileOrNull(path.join(root, file))) !== template) drifted.push(file);
  }
  return drifted;
}

/**
 * Re-render drifted generated files from the bundled templates. Returns the
 * files that were rewritten (empty when everything is already current). Never
 * touches `.env`, world data, or backups — only the env-interpolated templates.
 */
export async function syncProjectTemplates(dir: string): Promise<string[]> {
  const root = path.resolve(dir);
  const refreshed: string[] = [];
  for (const file of GENERATED_TEMPLATE_FILES) {
    const template = await readTemplate(file);
    const target = path.join(root, file);
    if ((await readFileOrNull(target)) === template) continue;
    await writeFile(target, template, { mode: 0o644 });
    refreshed.push(file);
  }
  return refreshed;
}

/**
 * Capture the current contents of the generated files so a failed upgrade can
 * restore them. Keeps the rollback guarantee intact: rolling back the image tag
 * without rolling back the compose topology can leave a new-topology compose
 * pointed at an old image, which may fail to boot.
 */
export async function snapshotProjectTemplates(dir: string): Promise<Map<string, string>> {
  const root = path.resolve(dir);
  const snapshot = new Map<string, string>();
  for (const file of GENERATED_TEMPLATE_FILES) {
    const body = await readFileOrNull(path.join(root, file));
    if (body !== null) snapshot.set(file, body);
  }
  return snapshot;
}

/** Restore generated files captured by {@link snapshotProjectTemplates}. */
export async function restoreProjectTemplates(dir: string, snapshot: Map<string, string>): Promise<void> {
  const root = path.resolve(dir);
  for (const [file, body] of snapshot) {
    await writeFile(path.join(root, file), body, { mode: 0o644 });
  }
}

async function readFileOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function readTemplate(file: string) {
  const templatePath = fileURLToPath(new URL(`../templates/${file}`, import.meta.url));
  return readFile(templatePath, "utf8");
}

async function writeNewFile(file: string, body: string, force: boolean) {
  if (!force && (await exists(file))) {
    throw new Error(`${file} already exists. Pass --force to overwrite it.`);
  }
  await writeFile(file, body, { mode: fileMode(file) });
}

// `.env` holds the RCON password, admin-rpc bearer token, and session secret —
// owner-only (0o600), never world-readable. Shell helpers stay executable;
// everything else is plain 0o644.
function fileMode(file: string): number {
  if (path.basename(file) === ".env") return 0o600;
  if (file.endsWith(".sh")) return 0o755;
  return 0o644;
}

async function exists(file: string) {
  try {
    await readFile(file);
    return true;
  } catch {
    return false;
  }
}

function projectReadme() {
  return [
    "# Hosted beacon",
    "",
    "This directory is a hosted beacon managed by the Beacon CLI.",
    "",
    "## First boot",
    "",
    "1. Review `.env`.",
    "2. Run `beacon doctor`.",
    "3. Run `beacon up`.",
    "4. Run `beacon status` until all services are healthy.",
    "5. Open the `Claim admin` URL printed by `beacon up` to create the first admin.",
    "   If missed, run `beacon restart` then `beacon logs admin-rpc` for a new URL.",
    "6. Run `beacon admin` to open the operator dashboard.",
    "",
    "Day-to-day admin (people, invites, Atlas listing profile, snapshots, audit,",
    "settings) lives in the web dashboard. The CLI just deploys, updates, and",
    "controls the stack.",
    "",
    "Player access is configured in the dashboard: use invite codes for gated",
    "servers, or set Atlas → Profile → Join policy to Open for public Minecraft",
    "login with automatic approval. Open is a public access change, and the",
    "dashboard requires an explicit acknowledgement before switching from Gated.",
    "",
    "This directory is also registered in the Beacon CLI fleet list, so bare",
    "`beacon` can switch between multiple hosted beacons on the same VPS.",
    "",
    "World data lives in `./data`; backups live in `./backups`.",
    "",
  ].join("\n");
}

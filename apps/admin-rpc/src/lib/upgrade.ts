// Web-triggered self-upgrade: admin-rpc spawns a detached one-shot helper
// container (the Beacon CLI image) that runs `beacon upgrade` and OUTLIVES the
// stack recreate. See packages/shared/src/upgrade-status.ts for the status
// contract and packages/shared/src/upgrade-helper.ts for the lock contract.
//
// Locking, in order of authority:
//  1. The helper container's FIXED name (`beacon-upgrade-helper`) is the
//     host-wide mutex — `docker create` is atomic, and every beacon on the
//     host can see who holds it via the labels.
//  2. The per-beacon status file is the UI/progress record AND blocks this
//     beacon's lifecycle ops while an upgrade is active. It is written
//     *before* the helper-image pull so a second applyUpgrade during a slow
//     pull is refused instead of racing (the old TOCTOU force-removed a live
//     helper).
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { checkUpgradeResources } from "@beacon/shared/host-resources";
import {
  UPGRADE_HELPER_CONTAINER,
  UPGRADE_HELPER_LABEL,
  UPGRADE_HELPER_MEMORY_BYTES,
  UPGRADE_HELPER_PROJECT_LABEL,
  UPGRADE_HELPER_TARGET_LABEL,
  hostBusyReason,
  legacyUpgradeHelperName,
  upgradeHelperHold,
  type UpgradeHelperHold,
} from "@beacon/shared/upgrade-helper";
import {
  UPGRADE_STATUS_PATH,
  UPGRADE_STATUS_SCHEMA_VERSION,
  isTerminalPhase,
  isUpgradeActive,
  parseUpgradeStatus,
  type UpgradeStatus,
} from "@beacon/shared/upgrade-status";
import type { ContainerRawInspect, DockerClient, RegistryAuth } from "./docker.js";

// BEACON_IMAGE_REGISTRY flips the registry host (default registry.beacon-mc.io,
// Beacon's own registry) so self-upgrade pulls the helper CLI image from whichever
// registry the stack uses; BEACON_CLI_IMAGE_REPO still overrides the full path.
const CLI_IMAGE_REPO =
  process.env.BEACON_CLI_IMAGE_REPO?.trim() ||
  `${process.env.BEACON_IMAGE_REGISTRY?.trim() || "registry.beacon-mc.io"}/thoughts-on-things/beacon/cli`;

// Persisted helper logs to keep under <data>/upgrade-logs (oldest reaped).
const HELPER_LOG_KEEP = 5;
const HELPER_LOG_TAIL_LINES = 400;

export function cliImageFor(target: string): string {
  return `${CLI_IMAGE_REPO}:${target}`;
}

// Registry knobs admin-rpc forwards to the upgrade helper so its `beacon upgrade`
// (compose pull + docker login + prune) resolves the SAME registry the stack runs
// from, not the built-in default. admin-rpc receives these from its own compose
// environment (docker-compose.yml); only set ones are forwarded.
const REGISTRY_HELPER_ENV = [
  "BEACON_IMAGE_REGISTRY",
  "BEACON_REGISTRY_USERNAME",
  "BEACON_REGISTRY_PASSWORD",
  "BEACON_CLI_IMAGE_REPO",
  "BEACON_IMAGE_REPO_PREFIX",
] as const;

export function readUpgradeStatus(
  path = UPGRADE_STATUS_PATH,
): UpgradeStatus | null {
  try {
    if (!existsSync(path)) return null;
    return parseUpgradeStatus(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function writeUpgradeStatus(
  status: UpgradeStatus,
  path = UPGRADE_STATUS_PATH,
): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(status, null, 2), "utf8");
}

export function upgradeStatusView(
  now: number,
  path = UPGRADE_STATUS_PATH,
): { active: boolean; status: UpgradeStatus | null } {
  const status = readUpgradeStatus(path);
  return { active: isUpgradeActive(status, now), status };
}

// Auth is only needed for private images; Beacon's registries serve anonymous
// pulls by default. GH_TOKEN authenticates GHCR (any username + the token as
// password); a custom registry (BEACON_IMAGE_REGISTRY) uses
// BEACON_REGISTRY_USERNAME/PASSWORD. The serveraddress is derived from the image
// host so the right registry is targeted either way.
function registryAuthFromEnv(image: string): RegistryAuth | undefined {
  const serveraddress = image.split("/")[0] || "ghcr.io";
  const token = process.env.GH_TOKEN?.trim();
  if (token && serveraddress.endsWith("ghcr.io")) {
    return { username: "x-access-token", password: token, serveraddress };
  }
  const username = process.env.BEACON_REGISTRY_USERNAME?.trim();
  const password = process.env.BEACON_REGISTRY_PASSWORD?.trim();
  if (username && password) {
    return { username, password, serveraddress };
  }
  return undefined;
}

export type SelfInfo = { dataVolume: string; project: string };

// Inspect our own container for the daemon-prefixed web-data volume name (so
// the helper writes the status file where we read it) and the compose project
// (which identifies this beacon among siblings on a shared host).
export async function inspectSelf(docker: DockerClient): Promise<SelfInfo | null> {
  const self = process.env.HOSTNAME?.trim();
  if (!self) return null;
  try {
    const raw = (await docker.inspectRaw(self)) as {
      Mounts?: Array<{ Destination?: string; Name?: string; Type?: string }>;
      Config?: { Labels?: Record<string, string> };
    };
    const dataVolume = raw.Mounts?.find(
      (m) => m.Destination === "/data" && m.Type === "volume",
    )?.Name;
    if (!dataVolume) return null;
    return {
      dataVolume,
      project: raw.Config?.Labels?.["com.docker.compose.project"] ?? "beacon",
    };
  } catch {
    return null;
  }
}

export type HostUpgradeHold = UpgradeHelperHold & { running: boolean };

/**
 * The host-wide lock state: who (if anyone) holds the upgrade helper. An
 * exited helper is "not held" — it's a finished run awaiting reap.
 */
export async function hostUpgradeHold(
  docker: DockerClient,
): Promise<HostUpgradeHold | null> {
  try {
    const raw = await docker.inspectRaw(UPGRADE_HELPER_CONTAINER);
    return {
      ...upgradeHelperHold(raw.Config?.Labels),
      running: raw.State?.Running === true,
    };
  } catch {
    return null;
  }
}

/** Tail of the helper container's logs (running or exited), or null. */
export async function readHelperLog(
  docker: DockerClient,
  lines = 200,
): Promise<string | null> {
  try {
    const log = await docker.tailLogs(UPGRADE_HELPER_CONTAINER, { lines });
    return log.trim() ? log : null;
  } catch {
    return null;
  }
}

export type SpawnUpgradeResult =
  | { ok: true; status: UpgradeStatus }
  | { ok: false; reason: string };

export async function spawnUpgrade(opts: {
  docker: DockerClient;
  target: string;
  previous: string;
  requestedByUserId: string | null;
  now: number;
  statusPath?: string;
}): Promise<SpawnUpgradeResult> {
  const statusPath = opts.statusPath ?? UPGRADE_STATUS_PATH;
  const projectDir = process.env.BEACON_PROJECT_DIR?.trim();
  if (!projectDir) {
    return {
      ok: false,
      reason:
        "BEACON_PROJECT_DIR is not set on admin-rpc. Redeploy with the Beacon CLI to enable web upgrades.",
    };
  }

  const self = await inspectSelf(opts.docker);
  if (!self) {
    return {
      ok: false,
      reason: "Could not resolve the web-data volume to track upgrade progress.",
    };
  }

  // Host-wide lock: refuse while any helper is running; reap (and persist the
  // logs of) a finished one. Checks the legacy per-project name too so a host
  // mid-rollout can't end up with two helpers.
  const slot = await prepareHelperSlot(opts.docker, self.project, statusPath);
  if (!slot.ok) return slot;

  // Refuse before any mutation when the host is too low on memory/disk to
  // absorb a pull + recreate. The helper re-checks before it mutates the
  // stack; this early copy gives the UI an instant, actionable answer.
  const gate = await checkUpgradeResources(dirname(statusPath));
  if (!gate.ok) {
    return { ok: false, reason: gate.failures.join("\n") };
  }

  // Go active BEFORE the (possibly minutes-long) helper-image pull so a
  // concurrent applyUpgrade is refused by the status check instead of racing.
  const status: UpgradeStatus = {
    schema: UPGRADE_STATUS_SCHEMA_VERSION,
    target: opts.target,
    previous: opts.previous,
    phase: "starting",
    done: false,
    ok: null,
    message: "Fetching the upgrade helper…",
    error: null,
    startedAt: opts.now,
    updatedAt: opts.now,
    requestedByUserId: opts.requestedByUserId,
  };
  writeUpgradeStatus(status, statusPath);

  const image = cliImageFor(opts.target);
  try {
    await opts.docker.pull(image, { auth: registryAuthFromEnv(image) });
  } catch (err) {
    const reason = `Could not pull upgrade helper image ${image}: ${asMessage(err)}`;
    finalizeStatus(status, reason, statusPath, opts.now);
    return { ok: false, reason };
  }

  const cliInstallDir = process.env.BEACON_CLI_INSTALL_DIR?.trim();

  const env = [
    `BEACON_UPGRADE_STATUS_FILE=${UPGRADE_STATUS_PATH}`,
    `BEACON_UPGRADE_PREVIOUS=${opts.previous}`,
    ...(opts.requestedByUserId
      ? [`BEACON_UPGRADE_USER=${opts.requestedByUserId}`]
      : []),
    ...(process.env.GH_TOKEN?.trim()
      ? [`GH_TOKEN=${process.env.GH_TOKEN.trim()}`]
      : []),
    ...REGISTRY_HELPER_ENV.flatMap((key) => {
      const value = process.env[key]?.trim();
      return value ? [`${key}=${value}`] : [];
    }),
    ...(cliInstallDir ? ["BEACON_HOST_CLI_DIR=/host-beacon-cli"] : []),
    "HOME=/root",
  ];

  const binds = [
    `${projectDir}:${projectDir}:rw`,
    `${self.dataVolume}:/data`,
    "/var/run/docker.sock:/var/run/docker.sock",
    // Mount the host CLI install dir so the helper can update the binary
    // after deploying the new stack.
    ...(cliInstallDir ? [`${cliInstallDir}:/host-beacon-cli:rw`] : []),
  ];

  // Mount the project dir at its OWN host path so compose recreates the stack
  // in place (it reads COMPOSE_PROJECT_NAME / the dir basename from there)
  // rather than duplicating it. The helper labels mark the lock holder; they
  // deliberately do NOT include compose labels, so `up --remove-orphans`
  // can't delete it mid-upgrade. No AutoRemove: a failed helper must leave
  // its logs behind (the next spawn persists + reaps them). Memory-capped so
  // the orchestrator itself can't pile onto a host that is already working.
  const payload: Record<string, unknown> = {
    Image: image,
    Cmd: ["upgrade", opts.target, "--yes", "--dir", projectDir],
    Env: env,
    WorkingDir: projectDir,
    Labels: {
      [UPGRADE_HELPER_LABEL]: "true",
      [UPGRADE_HELPER_PROJECT_LABEL]: self.project,
      [UPGRADE_HELPER_TARGET_LABEL]: opts.target,
    },
    HostConfig: {
      Binds: binds,
      Memory: UPGRADE_HELPER_MEMORY_BYTES,
      MemorySwap: UPGRADE_HELPER_MEMORY_BYTES,
    },
  };

  try {
    await opts.docker.create(UPGRADE_HELPER_CONTAINER, payload);
    await opts.docker.start(UPGRADE_HELPER_CONTAINER);
  } catch (err) {
    // A name conflict here means another beacon won the create race in the
    // window since prepareHelperSlot — surface it as "host busy", and always
    // finalize OUR status file so this beacon's lock isn't stuck active.
    const conflict = isNameConflict(err);
    const reason = conflict
      ? hostBusyReason((await hostUpgradeHold(opts.docker)) ?? { project: null, target: null })
      : `Could not start upgrade helper: ${asMessage(err)}`;
    finalizeStatus(status, reason, statusPath, opts.now);
    return { ok: false, reason };
  }

  return { ok: true, status };
}

export type CancelUpgradeResult = {
  cancelled: boolean;
  reason: string | null;
  status: UpgradeStatus | null;
};

/**
 * Force-release the host upgrade lock. Only the initiating beacon may cancel
 * a RUNNING helper (an admin of beacon B shouldn't yank beacon A's upgrade
 * out from under it); a helper that already exited is reaped unconditionally.
 * Always finalizes this beacon's status file so the UI and the lifecycle
 * lock recover immediately.
 */
export async function cancelUpgrade(opts: {
  docker: DockerClient;
  project: string;
  now: number;
  statusPath?: string;
}): Promise<CancelUpgradeResult> {
  const statusPath = opts.statusPath ?? UPGRADE_STATUS_PATH;

  let raw: ContainerRawInspect | null = null;
  try {
    raw = await opts.docker.inspectRaw(UPGRADE_HELPER_CONTAINER);
  } catch {
    raw = null;
  }

  if (raw) {
    const hold = upgradeHelperHold(raw.Config?.Labels);
    if (
      raw.State?.Running === true &&
      hold.project != null &&
      hold.project !== opts.project
    ) {
      return {
        cancelled: false,
        reason: `This upgrade was started from beacon "${hold.project}" — cancel it from that dashboard.`,
        status: readUpgradeStatus(statusPath),
      };
    }
    await persistHelperLog(opts.docker, UPGRADE_HELPER_CONTAINER, raw, statusPath);
    try {
      await opts.docker.remove(UPGRADE_HELPER_CONTAINER, { force: true });
    } catch (err) {
      return {
        cancelled: false,
        reason: `Could not remove the upgrade helper: ${asMessage(err)}`,
        status: readUpgradeStatus(statusPath),
      };
    }
  }

  const current = readUpgradeStatus(statusPath);
  if (current && !isTerminalPhase(current.phase)) {
    const cancelled: UpgradeStatus = {
      ...current,
      phase: "failed",
      done: true,
      ok: false,
      error:
        "Cancelled from the dashboard. The stack may be mid-upgrade; check /admin or run `beacon status` on the host.",
      updatedAt: opts.now,
    };
    writeUpgradeStatus(cancelled, statusPath);
    return { cancelled: true, reason: null, status: cancelled };
  }

  return {
    cancelled: raw != null,
    reason: raw ? null : "No upgrade is running.",
    status: current,
  };
}

/**
 * Make room for a new helper: refuse if one is RUNNING (host-wide lock held),
 * persist + reap one that already finished. Covers the legacy per-project
 * helper name from before the lock became host-global.
 */
async function prepareHelperSlot(
  docker: DockerClient,
  project: string,
  statusPath: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  for (const name of [
    UPGRADE_HELPER_CONTAINER,
    legacyUpgradeHelperName(project),
  ]) {
    let raw: ContainerRawInspect;
    try {
      raw = await docker.inspectRaw(name);
    } catch {
      continue; // absent — nothing to do
    }
    if (raw.State?.Running === true) {
      return { ok: false, reason: hostBusyReason(upgradeHelperHold(raw.Config?.Labels)) };
    }
    await persistHelperLog(docker, name, raw, statusPath);
    try {
      await docker.remove(name, { force: true });
    } catch {
      // The create below will fail loudly if the name is genuinely stuck.
    }
  }
  return { ok: true };
}

/**
 * Best-effort: save the (about to be reaped) helper's log into
 * `<data>/upgrade-logs/` so failures stay diagnosable after the container is
 * gone. Never throws — log persistence may not fail an upgrade operation.
 */
async function persistHelperLog(
  docker: DockerClient,
  name: string,
  raw: ContainerRawInspect,
  statusPath: string,
): Promise<void> {
  try {
    const log = await docker.tailLogs(name, { lines: HELPER_LOG_TAIL_LINES });
    if (!log.trim()) return;
    const dir = join(dirname(statusPath), "upgrade-logs");
    mkdirSync(dir, { recursive: true });
    const target =
      raw.Config?.Labels?.[UPGRADE_HELPER_TARGET_LABEL]?.replace(/[^\w.-]/g, "_") ||
      "unknown";
    writeFileSync(join(dir, `${Date.now()}-to-${target}.log`), log, "utf8");
    reapOldLogs(dir);
  } catch {
    // best-effort
  }
}

function reapOldLogs(dir: string): void {
  try {
    const logs = readdirSync(dir)
      .filter((f) => f.endsWith(".log"))
      .sort(); // names start with a ms timestamp → lexicographic = oldest first
    for (const stale of logs.slice(0, Math.max(0, logs.length - HELPER_LOG_KEEP))) {
      rmSync(join(dir, stale), { force: true });
    }
  } catch {
    // best-effort
  }
}

function finalizeStatus(
  status: UpgradeStatus,
  error: string,
  statusPath: string,
  now: number,
): void {
  writeUpgradeStatus(
    { ...status, phase: "failed", done: true, ok: false, error, updatedAt: now },
    statusPath,
  );
}

function isNameConflict(err: unknown): boolean {
  return asMessage(err).includes("409");
}

function asMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

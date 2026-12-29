// The Docker server host: the Minecraft server is a sibling container that
// admin-rpc drives over the Docker socket. Compose creates it on first boot;
// from then on Beacon replaces it (rename the old one aside, create the new
// one from the old one's shape plus the new env, roll back on failure).

import {
  getContainerHostProfile,
  setContainerHostProfile,
} from "@beacon/shared/container-profile-service";
import {
  BEACON_MANAGED_CONTAINER_LABEL,
  isBeaconManagedContainer,
} from "@beacon/shared/docker-labels";
import { isBeaconInternalEnvKey } from "@beacon/shared/java-runtime";
import {
  deriveContainerEnv,
  envArrayToMap,
  envEntryKey,
} from "@beacon/shared/managed-env-service";
import {
  minecraftHeapForLimit,
  minecraftMemoryLimit,
  parseMemToMiB,
} from "@beacon/shared/memory";
import { BEDROCK_PORT } from "@beacon/shared/bedrock-crossplay";
import { SIMPLE_VOICE_CHAT_PORT } from "@beacon/shared/voice-chat";

import {
  isDockerNotFoundError,
  parseInspect,
  type ContainerRawInspect,
  type DockerClient,
} from "../docker.js";
import { applyRuntimeShape } from "../runtime-container.js";
import { dockerStdinWriter } from "../server/stdin-console.js";
import type {
  BootSpec,
  HostLog,
  PublishedPort,
  ServerDefinition,
  ServerHost,
  ServerReplacement,
  ServerSnapshot,
} from "./types.js";

export class DockerServerHost implements ServerHost {
  readonly kind = "docker" as const;
  readonly name: string;
  // The container outlives admin-rpc: nothing to bring up or stop.
  readonly releaseGraceMs = 0;
  private readonly docker: DockerClient;
  private readonly stdin: (line: string) => Promise<void>;
  // The raw inspect each definition came from: what a replacement copies the
  // container's shape from. Kept here so callers can't depend on it.
  private readonly raws = new WeakMap<ServerDefinition, ContainerRawInspect>();

  constructor(options: { docker: DockerClient; containerName: string }) {
    this.docker = options.docker;
    this.name = options.containerName;
    this.stdin = dockerStdinWriter({ containerName: options.containerName });
  }

  async resume(): Promise<void> {}

  async release(): Promise<void> {}

  async inspect(): Promise<ServerSnapshot> {
    const raw = await this.docker.inspectRaw(this.name);
    return {
      ...parseInspect(raw),
      env: raw.Config?.Env ?? [],
      managed: isBeaconManagedContainer(raw.Config?.Labels),
      ports: readPublishedPorts(raw.HostConfig),
    };
  }

  stats() {
    return this.docker.stats(this.name);
  }

  logs(query?: Parameters<ServerHost["logs"]>[0]) {
    return this.docker.tailLogs(this.name, query);
  }

  writeStdin(line: string) {
    return this.stdin(line);
  }

  start() {
    return this.docker.start(this.name);
  }

  stop({ graceSec }: { graceSec: number }) {
    return this.docker.stop(this.name, { timeoutSec: graceSec });
  }

  restart({ graceSec }: { graceSec: number }) {
    return this.docker.restart(this.name, { timeoutSec: graceSec });
  }

  waitForHealthy(options: Parameters<ServerHost["waitForHealthy"]>[0]) {
    return this.docker.waitForHealthy(this.name, options);
  }

  waitForStopped(options: Parameters<ServerHost["waitForStopped"]>[0]) {
    return this.docker.waitForStopped(this.name, options);
  }

  // When the container is GONE (a manual `docker rm`, a half-finished
  // teardown), synthesize its shape from the stored host profile so a recreate
  // can materialize it from declared state instead of dead-ending. First boot
  // still belongs to compose: with no profile there is nothing to build from.
  async definition({
    db,
    log,
  }: Parameters<ServerHost["definition"]>[0]): Promise<ServerDefinition> {
    const profile = getContainerHostProfile(db);
    let raw: ContainerRawInspect;
    let materialized = false;
    try {
      raw = await this.docker.inspectRaw(this.name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missing = isDockerNotFoundError(err);
      if (!missing || !profile) {
        throw new Error(
          `pre-recreate inspect failed: ${msg}` +
            (missing
              ? "; no stored container profile to materialize from — bring the container up once (beacon deploy / docker compose up)"
              : ""),
        );
      }
      materialized = true;
      log(
        "warn",
        `container '${this.name}' is missing; materializing it from the stored host profile (captured ${new Date(profile.capturedAt).toISOString()}) + the declared state`,
      );
      raw = {
        Id: "",
        Name: `/${this.name}`,
        Image: profile.image,
        Config: {
          Image: profile.image,
          Env: profile.baseEnv,
          Labels: profile.labels,
          ...(profile.healthcheck ? { Healthcheck: profile.healthcheck } : {}),
        },
        HostConfig: profile.hostConfig,
        NetworkSettings: {
          Networks: profile.networks as NonNullable<
            ContainerRawInspect["NetworkSettings"]
          >["Networks"],
        },
      };
    }
    const def: ServerDefinition = {
      id: raw.Id,
      name: raw.Name,
      image: raw.Config?.Image ?? raw.Image,
      env: raw.Config?.Env ?? [],
      managed: isBeaconManagedContainer(raw.Config?.Labels),
      materialized,
      javaImage: profile?.javaImage,
    };
    this.raws.set(def, raw);
    return def;
  }

  // The base env keeps only entries outside Beacon's managed namespace: the
  // compose control plane (EULA, RCON_*) and operator extras. Everything else
  // is derived from declared state at materialize time.
  remember(
    def: ServerDefinition,
    { db, managedKeys, javaImage }: Parameters<ServerHost["remember"]>[1],
  ): void {
    if (def.materialized) return;
    const raw = this.rawOf(def);
    setContainerHostProfile(db, {
      image: def.image,
      javaImage,
      baseEnv: deriveContainerEnv([...def.env], {}, [...managedKeys]),
      labels: raw.Config?.Labels ?? {},
      hostConfig: raw.HostConfig ?? {},
      networks: raw.NetworkSettings?.Networks ?? {},
      healthcheck: raw.Config?.Healthcheck ?? null,
      capturedAt: Date.now(),
    });
  }

  // Any image the daemon can pull, on any runtime (runtime-container.ts).
  unsupportedBoot(_target: Parameters<ServerHost["unsupportedBoot"]>[0]): string | null {
    return null;
  }

  imageAvailable(image: string) {
    return this.docker.imageExists(image);
  }

  pullImage(image: string) {
    return this.docker.pull(image);
  }

  // The compose install runs admin-rpc and the server under the same uid.
  async shareFiles(): Promise<void> {}

  needsReshape(def: ServerDefinition, env: readonly string[]): boolean {
    return needsHostConfigRecreate(this.rawOf(def).HostConfig ?? {}, env);
  }

  async beginReplace(
    def: ServerDefinition,
    { log }: Parameters<ServerHost["beginReplace"]>[1],
  ): Promise<ServerReplacement> {
    const { docker, name } = this;
    const raw = this.rawOf(def);
    const parked = `${name}-pre-recreate-${Date.now()}`;
    if (!def.materialized) {
      await docker.rename(name, parked);
      log("info", `renamed old container → '${parked}'`);
    }
    const discardAttempt = () => docker.remove(name, { force: true }).catch(() => {});
    return {
      async create(spec: BootSpec) {
        return docker.create(name, buildCreatePayload(raw, spec));
      },
      discardAttempt,
      // Each step is caught on its own so a partial failure still attempts the
      // rest. If the rollback can't finish, the parked container is named.
      async rollback(why: string) {
        if (def.materialized) {
          log(
            "warn",
            `materialization failed (${why}); removing the new container, nothing to roll back to`,
          );
          await discardAttempt();
          return;
        }
        log("warn", `rolling back to the previous container (${why})`);
        await discardAttempt();
        try {
          await docker.rename(parked, name);
          await docker.start(name);
          log("info", "rollback: previous container restored and started");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log("error", `rollback failed: ${msg}: previous container is '${parked}'`);
        }
      },
      async commit() {
        if (def.materialized) return;
        await docker.remove(parked, { force: true }).catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          log("warn", `couldn't remove old container '${parked}': ${msg}`);
        });
        log("info", `removed old container '${parked}'`);
      },
    };
  }

  private rawOf(def: ServerDefinition): ContainerRawInspect {
    const raw = this.raws.get(def);
    if (!raw) throw new Error("server definition did not come from this host");
    return raw;
  }
}

// The create payload for a replacement: the old container's shape with the new
// env, image and runtime, plus the UDP ports compose always maps.
function buildCreatePayload(
  raw: ContainerRawInspect,
  spec: BootSpec,
): Record<string, unknown> {
  const payload = applyRuntimeShape(
    recreatePayload(raw, spec.env, spec.image),
    spec.fromRuntime,
    spec.toRuntime,
  );
  // A beacon created before a compose port existed reuses its old HostConfig
  // (or an older host profile), so without this it could enable the feature
  // and open ufw yet still have no host binding: players would never connect
  // until a manual recreate.
  ensureUdpPortBinding(
    payload,
    SIMPLE_VOICE_CHAT_PORT,
    readHostPort(process.env.MC_VOICE_HOST_PORT, SIMPLE_VOICE_CHAT_PORT),
  );
  ensureUdpPortBinding(
    payload,
    BEDROCK_PORT,
    readHostPort(process.env.MC_BEDROCK_HOST_PORT, BEDROCK_PORT),
  );
  return payload;
}

// Build a docker create payload from the old container's raw inspect.
// Keeps everything docker considers part of the container's identity
// (Image, Labels, Healthcheck, Volumes, Network attachments) but swaps
// the Env array.
//
// Docker create only attaches the first network from NetworkingConfig.
// For multi-network setups (compose with multiple networks attached)
// we'd need follow-up POST /networks/{id}/connect calls. For our
// single-network compose setup, the first-network path is enough; if
// that ever changes, expand here.
export function recreatePayload(
  raw: ContainerRawInspect,
  newEnv: string[],
  // The image the new container should run; omitted keeps the old one.
  image?: string,
): Record<string, unknown> {
  const networks = raw.NetworkSettings?.Networks ?? {};
  const networkEntries = Object.entries(networks);
  const networkingConfig =
    networkEntries.length > 0
      ? {
          EndpointsConfig: Object.fromEntries(
            networkEntries.map(([name, cfg]) => [
              name,
              { Aliases: cfg?.Aliases ?? undefined },
            ]),
          ),
        }
      : undefined;

  // Docker's create body uses the same Config keys as inspect, but they
  // are nested differently. We pass the whole Config back; docker
  // ignores fields it doesn't recognise.
  //
  // Strip Beacon-internal pseudo-keys (BEACON_*): they ride the managed-env
  // layer (persistence, loadouts, the settings form) but aren't real itzg env
  // — e.g. BEACON_JAVA_VERSION is consumed to pick the image, not passed to
  // the container. This is the single chokepoint where managed env becomes
  // container env, so the strip lives here.
  const containerEnv = newEnv.filter(
    (entry) => !isBeaconInternalEnvKey(envEntryKey(entry)),
  );
  // Mark the container Beacon-managed (compose labels are carried forward so
  // compose keeps tracking it). From here on its env/image are reconciled by
  // recreate, not the compose spec — the CLI reads this label to keep
  // `docker compose up` from recreating it back to .env values (which would
  // silently revert the applied loadout).
  const labels = {
    ...(raw.Config?.Labels ?? {}),
    [BEACON_MANAGED_CONTAINER_LABEL]: "true",
  };
  return {
    ...raw.Config,
    Labels: labels,
    Env: containerEnv,
    Image: image ?? raw.Config?.Image ?? raw.Image,
    HostConfig: reconcileMinecraftHostConfig(raw.HostConfig, containerEnv),
    NetworkingConfig: networkingConfig,
  };
}

// Ensure the create payload exposes + binds a UDP port that compose always
// maps (Simple Voice Chat, Bedrock). Idempotent: a binding already present (a
// fresh container Compose mapped, or a custom one the operator set) is left
// untouched, so this only ever ADDS the port to a container that lacked it.
// `hostPort` is the host side of the map (MC_VOICE_HOST_PORT,
// MC_BEDROCK_HOST_PORT).
export function ensureUdpPortBinding(
  payload: Record<string, unknown>,
  containerPort: number,
  hostPort: number,
): void {
  const key = `${containerPort}/udp`;

  const exposed = {
    ...((payload.ExposedPorts as Record<string, unknown> | undefined) ?? {}),
  };
  if (!(key in exposed)) exposed[key] = {};
  payload.ExposedPorts = exposed;

  const hostConfig = {
    ...((payload.HostConfig as Record<string, unknown> | undefined) ?? {}),
  };
  const bindings = {
    ...((hostConfig.PortBindings as Record<string, unknown> | undefined) ?? {}),
  };
  if (!(key in bindings)) {
    bindings[key] = [{ HostIp: "", HostPort: String(hostPort) }];
  }
  hostConfig.PortBindings = bindings;
  payload.HostConfig = hostConfig;
}

function readHostPort(raw: string | undefined, fallback: number): number {
  return parsePort(raw) ?? fallback;
}

function parsePort(raw: unknown): number | null {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
}

// The first host binding of each published `<port>/<protocol>`.
export function readPublishedPorts(
  hostConfig: Record<string, unknown> | undefined,
): PublishedPort[] {
  const bindings = hostConfig?.PortBindings as
    | Record<string, Array<{ HostPort?: string }> | null | undefined>
    | undefined;
  const ports: PublishedPort[] = [];
  for (const [key, binds] of Object.entries(bindings ?? {})) {
    const [port, protocol = "tcp"] = key.split("/");
    const serverPort = parsePort(port);
    const hostPort = parsePort(binds?.[0]?.HostPort);
    if (serverPort === null || hostPort === null) continue;
    if (protocol !== "tcp" && protocol !== "udp") continue;
    ports.push({ protocol, serverPort, hostPort });
  }
  return ports;
}

function needsHostConfigRecreate(
  hostConfig: Record<string, unknown>,
  newEnv: readonly string[],
): boolean {
  const expected = desiredMinecraftMemoryLimitBytes(newEnv);
  const current = numericHostConfigValue(hostConfig, "Memory");
  if (expected != null && current != null && current > 0 && current !== expected) {
    return true;
  }
  // Opt-in CPU cap: a changed (positive) MC_CPU_LIMIT needs a recreate to take
  // effect, even when the container env is otherwise unchanged.
  const desiredCpu = desiredMinecraftCpuNanos();
  if (desiredCpu != null) {
    const currentCpu = numericHostConfigValue(hostConfig, "NanoCpus") ?? 0;
    if (currentCpu !== desiredCpu) return true;
  }
  return false;
}

function reconcileMinecraftHostConfig(
  hostConfig: Record<string, unknown>,
  newEnv: readonly string[],
): Record<string, unknown> {
  let next: Record<string, unknown> = hostConfig;

  // Memory: keep the container cap in lockstep with the declared heap, but
  // only when a limit already exists — never impose one on an unlimited box.
  const expected = desiredMinecraftMemoryLimitBytes(newEnv);
  const current = numericHostConfigValue(hostConfig, "Memory");
  if (expected != null && current != null && current > 0) {
    next = { ...next, Memory: expected };
    const memorySwap = numericHostConfigValue(hostConfig, "MemorySwap");
    if (memorySwap != null && memorySwap > 0 && memorySwap < expected) {
      next.MemorySwap = expected;
    }
    const reservation = numericHostConfigValue(hostConfig, "MemoryReservation");
    if (reservation != null && reservation > expected) {
      next.MemoryReservation = expected;
    }
  }

  // CPU: opt-in NanoCpus cap from MC_CPU_LIMIT (in cores). Only ever SETS a
  // positive cap — an unset/0 limit is left untouched, so the default path is
  // a pure no-op and existing installs are unaffected until an operator opts
  // in. Removing a cap entirely is a compose-side recreate (see docs).
  const desiredCpu = desiredMinecraftCpuNanos();
  if (desiredCpu != null) {
    const currentCpu = numericHostConfigValue(next, "NanoCpus") ?? 0;
    if (currentCpu !== desiredCpu) next = { ...next, NanoCpus: desiredCpu };
  }

  return next;
}

// Desired Minecraft container CPU quota in Docker NanoCpus (cores × 1e9), or
// null to leave it unmanaged. Read from the compose-provided MC_CPU_LIMIT (in
// whole/fractional cores); 0, unset, or garbage means "no Beacon-managed cap".
function desiredMinecraftCpuNanos(): number | null {
  const raw = (process.env.MC_CPU_LIMIT ?? "").trim();
  if (!raw) return null;
  const cpus = Number(raw);
  if (!Number.isFinite(cpus) || cpus <= 0) return null;
  return Math.round(cpus * 1e9);
}

function desiredMinecraftMemoryLimitBytes(newEnv: readonly string[]): number | null {
  const heap = minecraftHeapForLimit(
    new Map(Object.entries(envArrayToMap(newEnv))),
  );
  const limitMiB = parseMemToMiB(minecraftMemoryLimit(heap));
  if (limitMiB == null) return null;
  return Math.ceil(limitMiB * 1024 * 1024);
}

function numericHostConfigValue(
  hostConfig: Record<string, unknown>,
  key: string,
): number | null {
  const value = hostConfig[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

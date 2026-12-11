// The container shape each server runtime needs, for recreates that move the
// server from one runtime to another (a loader switch to or from Pumpkin).
//
// Within one runtime the recreate carries the container's shape forward
// verbatim from the old container, so compose stays the source of truth for
// it. Crossing runtimes can't: the itzg image boots through Beacon's
// smart-sleep entrypoint with the world at /data, Pumpkin runs its own binary
// as an unprivileged user with the world at /pumpkin. This table is that
// difference, and the only place it lives. The itzg row mirrors the
// `minecraft` service in docker-compose.yml; keep them in sync.

import {
  resolveServerImage,
  type ResolvedServerImage,
} from "@beacon/shared/java-runtime";
import {
  PUMPKIN_RELEASE,
  type LoaderKind,
  type ServerRuntimeId,
} from "@beacon/shared/server-loader";

export type RuntimeContainerShape = {
  /** Where the host `./data` directory is mounted. */
  dataMountTarget: string;
  entrypoint: string[];
  workingDir: string;
  /** Container user; "" keeps the image's default. */
  user: (env: ReadonlyMap<string, string>) => string;
  healthcheck: {
    Test: string[];
    Interval: number;
    Timeout: number;
    StartPeriod: number;
    Retries: number;
  };
};

const SECOND_NS = 1_000_000_000;

export const RUNTIME_CONTAINERS: Readonly<Record<ServerRuntimeId, RuntimeContainerShape>> = {
  itzg: {
    dataMountTarget: "/data",
    entrypoint: ["/bin/bash", "/beacon/minecraft-smart-sleep-entrypoint.sh"],
    workingDir: "/data",
    // The image starts as root and drops to UID/GID itself.
    user: () => "",
    healthcheck: {
      Test: ["CMD", "mc-health"],
      Interval: 30 * SECOND_NS,
      Timeout: 10 * SECOND_NS,
      StartPeriod: 120 * SECOND_NS,
      Retries: 5,
    },
  },
  pumpkin: {
    dataMountTarget: "/pumpkin",
    entrypoint: ["/usr/local/bin/pumpkin"],
    workingDir: "/pumpkin",
    // Run as the owner of ./data (the itzg image's UID/GID, 1000 unless the
    // operator changed it), not the image's own 2613, so the server can write
    // the world it inherits and itzg can still read it after switching back.
    user: (env) => `${env.get("UID") || "1000"}:${env.get("GID") || "1000"}`,
    // Pumpkin's own image healthcheck, verbatim: its Dockerfile installs
    // netcat-openbsd for exactly this (checked at the 0.2.2 tag).
    healthcheck: {
      Test: ["CMD-SHELL", "nc -z 127.0.0.1 25565 || exit 1"],
      Interval: 15 * SECOND_NS,
      Timeout: 3 * SECOND_NS,
      StartPeriod: 60 * SECOND_NS,
      Retries: 5,
    },
  },
};

// Env the old image set that must not follow the server into another image:
// Docker layers a container's Env over the image's, so a carried-over PATH
// from the Pumpkin image would hide `java` from the itzg image.
const IMAGE_OWNED_ENV = new Set([
  "PATH",
  "HOME",
  "HOSTNAME",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "RUST_BACKTRACE",
  "JAVA_HOME",
  "JAVA_VERSION",
]);

/**
 * Rewrites a create payload built from a `from`-runtime container so it boots
 * the `to` runtime: entrypoint, working dir, user, healthcheck, the data mount
 * target, and image-owned env. A no-op when the runtime doesn't change.
 */
export function applyRuntimeShape(
  payload: Record<string, unknown>,
  from: ServerRuntimeId,
  to: ServerRuntimeId,
): Record<string, unknown> {
  if (from === to) return payload;
  const source = RUNTIME_CONTAINERS[from];
  const target = RUNTIME_CONTAINERS[to];

  const env = ((payload.Env as string[] | undefined) ?? []).filter(
    (entry) => !IMAGE_OWNED_ENV.has(entry.split("=", 1)[0]!.toUpperCase()),
  );
  const envMap = new Map(
    env.map((entry) => {
      const idx = entry.indexOf("=");
      return [entry.slice(0, idx < 0 ? undefined : idx), idx < 0 ? "" : entry.slice(idx + 1)];
    }),
  );

  const hostConfig = { ...((payload.HostConfig as Record<string, unknown> | undefined) ?? {}) };
  if (Array.isArray(hostConfig.Binds)) {
    hostConfig.Binds = (hostConfig.Binds as string[]).map((bind) =>
      retargetBind(bind, source.dataMountTarget, target.dataMountTarget),
    );
  }
  if (Array.isArray(hostConfig.Mounts)) {
    hostConfig.Mounts = (hostConfig.Mounts as Array<Record<string, unknown>>).map((mount) =>
      mount.Target === source.dataMountTarget ? { ...mount, Target: target.dataMountTarget } : mount,
    );
  }

  return {
    ...payload,
    Env: env,
    Entrypoint: target.entrypoint,
    Cmd: [],
    WorkingDir: target.workingDir,
    User: target.user(envMap),
    Healthcheck: target.healthcheck,
    HostConfig: hostConfig,
  };
}

// "host:container[:mode]" with the container side swapped when it is the data
// mount. Host paths may contain ':' only on Windows drive letters, which a
// Linux engine never reports, so the last one or two fields are the target.
function retargetBind(bind: string, fromTarget: string, toTarget: string): string {
  const parts = bind.split(":");
  const hasMode = parts.length >= 3 && !parts[parts.length - 1]!.startsWith("/");
  const targetIndex = hasMode ? parts.length - 2 : parts.length - 1;
  if (parts[targetIndex] !== fromTarget) return bind;
  parts[targetIndex] = toTarget;
  return parts.join(":");
}

// The itzg image a Java loader falls back to when the server has never run one
// (it started on Pumpkin). Matches the compose default.
const DEFAULT_ITZG_IMAGE = "itzg/minecraft-server:java25";

/**
 * The image the recreated container runs. Pumpkin runs the pinned release;
 * a Java loader resolves its JRE as before, starting from the running image,
 * or from the last itzg image (`javaImage`) when coming back from Pumpkin.
 */
export function resolveRuntimeImage(input: {
  fromRuntime: ServerRuntimeId;
  toRuntime: ServerRuntimeId;
  currentImage: string;
  javaImage: string | undefined;
  mcVersion: string | undefined;
  loaderKind: LoaderKind;
  override: string | undefined;
}): ResolvedServerImage {
  if (input.toRuntime === "pumpkin") {
    const image = PUMPKIN_RELEASE.image;
    return {
      image,
      changed: image !== input.currentImage,
      reason: `Pumpkin ${PUMPKIN_RELEASE.version} (Minecraft ${PUMPKIN_RELEASE.minecraftVersion})`,
    };
  }
  const base =
    input.fromRuntime === "itzg" ? input.currentImage : (input.javaImage ?? DEFAULT_ITZG_IMAGE);
  const resolved = resolveServerImage({
    currentImage: base,
    mcVersion: input.mcVersion,
    loaderKind: input.loaderKind,
    override: input.override,
  });
  return {
    image: resolved.image,
    changed: resolved.image !== input.currentImage,
    reason: base === input.currentImage ? resolved.reason : `back on ${base}: ${resolved.reason}`,
  };
}

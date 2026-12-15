// `serverHost()` is the one entry point to where the Minecraft server runs:
// see types.ts. Built on first use from the environment.

import { dirname, join } from "node:path";

import { createDockerClient } from "../docker.js";
import { DockerServerHost } from "./docker.js";
import { ProcessServerHost } from "./process.js";
import type { ServerHost, ServerSnapshot } from "./types.js";

export type * from "./types.js";
export { DockerServerHost } from "./docker.js";
export { ProcessServerHost } from "./process.js";

let instance: ServerHost | null = null;

export function serverHost(): ServerHost {
  instance ??= createServerHost(process.env);
  return instance;
}

export function createServerHost(env: NodeJS.ProcessEnv): ServerHost {
  const kind = env.BEACON_SERVER_HOST?.trim() || "docker";
  const name = env.MINECRAFT_CONTAINER ?? "minecraft";
  switch (kind) {
    case "docker":
      return new DockerServerHost({ docker: createDockerClient(), containerName: name });
    case "process": {
      const image = env.BEACON_SERVER_IMAGE?.trim();
      if (!image) {
        throw new Error(
          "BEACON_SERVER_HOST=process needs BEACON_SERVER_IMAGE (the server image this one is built on)",
        );
      }
      return new ProcessServerHost({
        name,
        image,
        command: commandFromEnv(env, "BEACON_SERVER_COMMAND") ?? [
          "/bin/bash",
          "/beacon/minecraft-smart-sleep-entrypoint.sh",
        ],
        healthCommand: commandFromEnv(env, "BEACON_SERVER_HEALTH_COMMAND") ?? ["mc-health"],
        cwd: env.BEACON_SERVER_DIR?.trim() || "/data",
        stateFile:
          env.BEACON_SERVER_STATE_FILE?.trim() ||
          join(dirname(env.DB_PATH ?? "/data/db.sqlite"), "server-host.json"),
        baseEnv: env,
        gameUid: env.BEACON_GAME_UID ? Number(env.BEACON_GAME_UID) : undefined,
      });
    }
    default:
      throw new Error(
        `BEACON_SERVER_HOST=${kind} is not a known server host (expected docker or process)`,
      );
  }
}

// A command as a JSON array of strings (no shell parsing), or null when unset.
function commandFromEnv(env: NodeJS.ProcessEnv, key: string): string[] | null {
  const raw = env[key]?.trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every((p) => typeof p === "string")
  ) {
    throw new Error(`${key} must be a JSON array of strings, e.g. ["/start"]`);
  }
  return parsed;
}

/** Test seam: route `serverHost()` to a fake. `null` restores the real one. */
export function _setServerHostForTests(host: ServerHost | null): void {
  instance = host;
}

/** The host port a server port is published on, or null when it isn't. */
export function hostPortFor(
  snapshot: Pick<ServerSnapshot, "ports">,
  protocol: "tcp" | "udp",
  serverPort: number,
): number | null {
  return (
    snapshot.ports.find((p) => p.protocol === protocol && p.serverPort === serverPort)?.hostPort ??
    null
  );
}

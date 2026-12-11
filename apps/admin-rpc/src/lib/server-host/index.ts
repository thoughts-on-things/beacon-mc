// `serverHost()` is the one entry point to where the Minecraft server runs:
// see types.ts. Built on first use from the environment.

import { createDockerClient } from "../docker.js";
import { DockerServerHost } from "./docker.js";
import type { ServerHost, ServerSnapshot } from "./types.js";

export type * from "./types.js";
export { DockerServerHost } from "./docker.js";

let instance: ServerHost | null = null;

export function serverHost(): ServerHost {
  instance ??= createServerHost(process.env);
  return instance;
}

export function createServerHost(env: NodeJS.ProcessEnv): ServerHost {
  const kind = env.BEACON_SERVER_HOST?.trim() || "docker";
  switch (kind) {
    case "docker":
      return new DockerServerHost({
        docker: createDockerClient(),
        containerName: env.MINECRAFT_CONTAINER ?? "minecraft",
      });
    default:
      throw new Error(`BEACON_SERVER_HOST=${kind} is not a known server host (expected docker)`);
  }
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
    snapshot.ports.find((p) => p.protocol === protocol && p.serverPort === serverPort)
      ?.hostPort ?? null
  );
}

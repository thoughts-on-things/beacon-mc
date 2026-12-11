// admin-rpc's connection to the Minecraft server it manages.
//
// `gameServer()` is the one entry point: `gameServer().control` for the typed
// management surface, `gameServer().console` for raw commands. Which transport
// sits behind them follows the live server's runtime (see `SERVER_RUNTIMES`
// in @beacon/shared/server-loader): RCON for the itzg image, the Management
// Protocol plus stdin for Pumpkin. Callers never know or care which one it is.
//
// Beacon runs one Minecraft server per beacon, so there is one connection per
// process, built on first use. A loader switch that changes the runtime closes
// it and opens one over the new protocol; the live loader is re-read after
// every recreate (see live-container-env.ts).

import {
  loaderRuntime,
  type ServerControlProtocol,
} from "@beacon/shared/server-loader";
import { getLiveLoader } from "../live-container-env.js";
import { readManagementSecret, PUMPKIN_MANAGEMENT_PORT } from "../pumpkin-config.js";
import type { CommandRunner, GameConsole } from "./console.js";
import type { ServerControl } from "./control.js";
import { ServerUnavailableError } from "./errors.js";
import { createMsmpClient } from "./msmp-client.js";
import { createMsmpControl } from "./msmp-control.js";
import { createRconConsole } from "./rcon-console.js";
import { createStdinConsole, dockerStdinWriter } from "./stdin-console.js";
import { createVanillaControl } from "./vanilla-control.js";

export type ServerConnection = {
  readonly console: GameConsole;
  readonly control: ServerControl;
};

/** A connection that manages the server through vanilla commands on `console`. */
export function consoleConnection(console: GameConsole): ServerConnection {
  return { console, control: createVanillaControl(console) };
}

function connect(protocol: ServerControlProtocol): ServerConnection {
  switch (protocol) {
    case "rcon":
      return consoleConnection(createRconConsole());
    case "msmp": {
      const host = process.env.MINECRAFT_HOST ?? "minecraft";
      const dataDir = process.env.DATA_DIR ?? "/mc-data";
      const client = createMsmpClient(() => {
        const secret = readManagementSecret(dataDir);
        if (!secret) {
          throw new ServerUnavailableError("no management secret in pumpkin.toml yet");
        }
        return { url: `ws://${host}:${PUMPKIN_MANAGEMENT_PORT}/`, secret };
      });
      const console = createStdinConsole(
        dockerStdinWriter({ containerName: process.env.MINECRAFT_CONTAINER ?? "minecraft" }),
      );
      return {
        console: { ...console, close: async () => { await client.close(); } },
        control: createMsmpControl(client),
      };
    }
  }
}

let active: { protocol: ServerControlProtocol; connection: ServerConnection } | null = null;
let override: ServerConnection | null = null;

async function current(): Promise<ServerConnection> {
  if (override) return override;
  const protocol = loaderRuntime(await getLiveLoader()).control;
  if (active?.protocol !== protocol) {
    // A switch to another runtime: the old server is gone, so is its link.
    const previous = active?.connection;
    active = { protocol, connection: connect(protocol) };
    void previous?.console.close().catch(() => {});
  }
  return active.connection;
}

// The connection `gameServer()` hands out resolves the live protocol on each
// call, so a long-lived reference (a scheduler holding `gameServer().control`)
// follows a loader switch instead of talking to the old runtime.
const live: ServerConnection = {
  console: {
    run: async (command) => (await current()).console.run(command),
    exclusive: async <T>(fn: (run: CommandRunner) => Promise<T>) =>
      (await current()).console.exclusive(fn),
    close: closeServerConnection,
  },
  control: delegateControl(async () => (await current()).control),
};

export function gameServer(): ServerConnection {
  return override ?? live;
}

/** Drop every server connection (shutdown). The next call reconnects. */
export async function closeServerConnection(): Promise<void> {
  const open = active?.connection;
  active = null;
  await open?.console.close();
}

/** Test seam: route `gameServer()` to a fake. `null` restores the real one. */
export function _setServerForTests(connection: ServerConnection | null): void {
  override = connection;
}

function delegateControl(resolve: () => Promise<ServerControl>): ServerControl {
  const via =
    <A extends unknown[], R>(pick: (control: ServerControl) => (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> =>
      pick(await resolve())(...args);
  return {
    ping: via((c) => c.ping),
    players: via((c) => c.players),
    allowlist: {
      list: via((c) => c.allowlist.list),
      add: via((c) => c.allowlist.add),
      remove: via((c) => c.allowlist.remove),
    },
    operators: {
      add: via((c) => c.operators.add),
      remove: via((c) => c.operators.remove),
    },
    bans: {
      ban: via((c) => c.bans.ban),
      pardon: via((c) => c.bans.pardon),
      banIp: via((c) => c.bans.banIp),
      pardonIp: via((c) => c.bans.pardonIp),
    },
    broadcast: via((c) => c.broadcast),
    tell: via((c) => c.tell),
    save: via((c) => c.save),
    setAutosave: via((c) => c.setAutosave),
  };
}

export type { CommandRunner, GameConsole } from "./console.js";
export {
  converged,
  plainText,
  type ChangeOutcome,
  type OnlinePlayer,
  type OnlinePlayers,
  type ServerControl,
  type TextComponent,
  type TextComponentObject,
} from "./control.js";
export { ServerUnavailableError } from "./errors.js";

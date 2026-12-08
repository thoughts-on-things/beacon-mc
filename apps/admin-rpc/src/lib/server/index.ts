// admin-rpc's connection to the Minecraft server it manages.
//
// `gameServer()` is the one entry point: `gameServer().control` for the typed
// management surface, `gameServer().console` for raw commands. Which transport
// sits behind them follows the runtime's control protocol (see
// `SERVER_RUNTIMES` in @beacon/shared/server-loader); callers never know or
// care which one it is.
//
// Beacon runs one Minecraft server per beacon, so there is one connection per
// process, built on first use.

import {
  SERVER_RUNTIMES,
  type ServerControlProtocol,
} from "@beacon/shared/server-loader";
import type { GameConsole } from "./console.js";
import type { ServerControl } from "./control.js";
import { createRconConsole } from "./rcon-console.js";
import { createVanillaControl } from "./vanilla-control.js";

export type ServerConnection = {
  readonly protocol: ServerControlProtocol;
  readonly console: GameConsole;
  readonly control: ServerControl;
};

/** A connection that manages the server through vanilla commands on `console`. */
export function consoleConnection(
  protocol: ServerControlProtocol,
  console: GameConsole,
): ServerConnection {
  return { protocol, console, control: createVanillaControl(console) };
}

function connect(protocol: ServerControlProtocol): ServerConnection {
  switch (protocol) {
    case "rcon":
      return consoleConnection(protocol, createRconConsole());
  }
}

let active: ServerConnection | null = null;

export function gameServer(): ServerConnection {
  // Every runtime Beacon ships today manages its server over the same
  // protocol, so the connection doesn't depend on which loader is live. When a
  // runtime with another protocol lands, resolve it from the active loader
  // here, and close the old connection when a loader switch changes it.
  active ??= connect(SERVER_RUNTIMES.itzg.control);
  return active;
}

/** Drop the server connection (shutdown). The next `gameServer()` reconnects. */
export async function closeServerConnection(): Promise<void> {
  const current = active;
  active = null;
  await current?.console.close();
}

/** Test seam: route `gameServer()` to a fake. `null` restores the real one. */
export function _setServerForTests(connection: ServerConnection | null): void {
  active = connection;
}

export type { CommandRunner, GameConsole } from "./console.js";
export {
  converged,
  type ChangeOutcome,
  type OnlinePlayer,
  type OnlinePlayers,
  type ServerControl,
  type TextComponent,
  type TextComponentObject,
} from "./control.js";
export { ServerUnavailableError } from "./errors.js";

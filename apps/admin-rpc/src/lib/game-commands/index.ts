// Public entrypoint for the in-game command system.

import { BUILTIN_COMMANDS, GameCommandRouter, type GameCommandRouterOptions } from "./dispatcher.js";

export { GameCommandRouter } from "./dispatcher.js";
export type { GameCommandRouterOptions } from "./dispatcher.js";
export type { GameCommandDispatcher } from "./types.js";

export function buildGameCommandRouter(opts: GameCommandRouterOptions): GameCommandRouter {
  return new GameCommandRouter(opts);
}

// Built-in command metadata for the admin "Commands" panel, rendered against
// the active prefix. Custom commands are read straight from the settings row.
// `aliases` is copied to a mutable array so the shape matches the RPC contract.
export function builtinCommandDescriptors(prefix: string) {
  return BUILTIN_COMMANDS.map((c) => ({
    name: c.name,
    aliases: [...c.aliases],
    summary: c.summary,
    usage: c.usage(prefix),
    minRole: c.minRole,
    source: c.source,
  }));
}

// Floodgate's allowlist commands, for Bedrock players on crossplay servers.
//
// A Bedrock player has no Mojang account, so vanilla `whitelist add <name>`
// can't resolve them. Floodgate's `fwhitelist` adds them by their Floodgate
// UUID instead (or removes them by UUID or gamertag). These are plugin
// commands, so they only exist on a server running Floodgate; anywhere else
// the reply is vanilla's "unknown command" (see `isUnknownCommandReply`).

import { isFloodgateUuid } from "@beacon/shared/bedrock-crossplay";
import type { CommandRunner } from "./console.js";
import type { ChangeOutcome } from "./control.js";
import { assertCommandSafePlayerName, classifyReply } from "./vanilla-control.js";

const ADD = { unchanged: /already/i, changed: /added/i };
const REMOVE = { unchanged: /not whitelisted/i, changed: /removed/i };

export type FloodgateAllowlist = {
  add(uuid: string): Promise<ChangeOutcome>;
  /** By Floodgate UUID, or by gamertag when Beacon doesn't know the UUID. */
  remove(uuidOrGamertag: string): Promise<ChangeOutcome>;
};

export function createFloodgateAllowlist(run: CommandRunner): FloodgateAllowlist {
  return {
    add: async (uuid) => {
      assertFloodgateUuid(uuid);
      return classifyReply(await run(`fwhitelist add ${uuid}`), ADD);
    },
    remove: async (target) => {
      if (!isFloodgateUuid(target)) assertCommandSafePlayerName(target);
      return classifyReply(await run(`fwhitelist remove ${target}`), REMOVE);
    },
  };
}

function assertFloodgateUuid(uuid: string): void {
  if (!isFloodgateUuid(uuid)) {
    throw new Error(`invalid Floodgate UUID: ${JSON.stringify(uuid)}`);
  }
}

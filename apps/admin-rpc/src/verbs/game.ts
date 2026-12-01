// Admin verbs for the in-game command system: read the config + command
// catalog, toggle/configure the system, and CRUD operator-defined commands.
// The dispatcher (chat-ingest side) is the consumer; these are the editor.
// All admin-only — authoring a custom command can run a server command as the
// console — and audited by the router like every verb.

import {
  deleteCustomCommand,
  getGameCommandConfig,
  listCustomCommands,
  setGameCommandConfig,
  upsertCustomCommand,
} from "@beacon/shared/game-command-service";
import { builtinCommandDescriptors } from "../lib/game-commands/index.js";
import { defineVerb } from "./registry.js";

export const commandsGet = defineVerb("game.commands.get", async (_args, ctx) => {
  const config = getGameCommandConfig(ctx.db);
  return {
    config,
    builtins: builtinCommandDescriptors(config.prefix),
    custom: listCustomCommands(ctx.db),
  };
});

export const configSet = defineVerb("game.config.set", async (args, ctx) => {
  return setGameCommandConfig(ctx.db, args);
});

export const commandsUpsert = defineVerb("game.commands.upsert", async (args, ctx) => {
  return { custom: upsertCustomCommand(ctx.db, args) };
});

export const commandsDelete = defineVerb("game.commands.delete", async ({ name }, ctx) => {
  return { custom: deleteCustomCommand(ctx.db, name) };
});

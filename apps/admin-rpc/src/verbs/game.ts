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
import { getGameRule } from "@beacon/shared/game-rules";
import { loaderSupports } from "@beacon/shared/server-loader";
import { readGameRules, writeGameRule } from "../lib/game-rules.js";
import { getLiveLoader } from "../lib/live-container-env.js";
import { gameServer, ServerUnavailableError } from "../lib/server/index.js";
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

export const rulesGet = defineVerb("game.rules.get", async () => {
  if (!loaderSupports(await getLiveLoader(), "commandReplies")) {
    return { unavailable: "unsupported" as const, rules: [] };
  }
  try {
    return { unavailable: null, rules: await readGameRules(gameServer().console.run) };
  } catch (err) {
    if (err instanceof ServerUnavailableError) {
      return { unavailable: "offline" as const, rules: [] };
    }
    throw err;
  }
});

export const rulesSet = defineVerb("game.rules.set", async ({ id, value }) => {
  const rule = getGameRule(id)!; // the input schema checked it
  const loader = await getLiveLoader();
  if (!loaderSupports(loader, "commandReplies")) {
    throw new Error(`${loader.label} doesn't answer console commands, so Beacon can't change its game rules.`);
  }
  const saved = await writeGameRule(gameServer().console.run, rule, value, {
    perDimension: loader.kind === "plugin",
  });
  return { id, value: saved };
});

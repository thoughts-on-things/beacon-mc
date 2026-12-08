// Compiles an operator-defined `CustomCommand` into a runnable `GameCommand`.
//
// The security boundary lives here. The template is operator-authored (trusted:
// operators already have unrestricted `console.execute`). Player input only
// ever reaches the template through `bindParams` → the typed value parsers,
// each of which rejects anything outside a command-safe charset. `substitute`
// therefore can only ever splice already-validated tokens, so a player cannot
// inject a second command, a selector, or an argument the operator didn't
// declare.

import {
  commandUsage,
  IMPLICIT_PLAYER_PLACEHOLDER,
  type CommandParam,
  type CustomCommand,
} from "@beacon/shared/game-command-service";

import {
  parseEnumValue,
  parseIntValue,
  parsePlayerValue,
  parseWordValue,
  tokenizeArgs,
  type ValueResult,
} from "./args.js";
import { defineGameCommand, type ParsedArgs } from "./define.js";
import { BEACON_LABEL, text } from "./reply.js";
import type { GameCommand } from "./types.js";

function parseParamValue(param: CommandParam, token: string, label: string): ValueResult {
  switch (param.type) {
    case "word":
      return parseWordValue(token, label);
    case "player":
      return parsePlayerValue(token, label);
    case "enum":
      return parseEnumValue(token, param.options, label);
    case "int":
      return parseIntValue(token, { min: param.min, max: param.max }, label);
  }
}

// Bind positional tokens to declared params, validating each by type. Missing
// required params and surplus tokens are usage errors; an absent optional param
// binds to the empty string.
function bindParams(
  params: readonly CommandParam[],
  tokens: string[],
): ParsedArgs<Record<string, string>> {
  if (tokens.length > params.length) {
    return { ok: false, error: "too many arguments" };
  }
  const values: Record<string, string> = {};
  for (let i = 0; i < params.length; i++) {
    const param = params[i]!;
    const label = param.label ?? param.name;
    const token = tokens[i];
    if (token === undefined) {
      if (param.required !== false) return { ok: false, error: `missing <${label}>` };
      values[param.name] = "";
      continue;
    }
    const result = parseParamValue(param, token, label);
    if (!result.ok) return result;
    values[param.name] = result.value;
  }
  return { ok: true, value: values };
}

function substitute(template: string, values: Record<string, string>, player: string): string {
  return template.replace(/\{([a-z][a-z0-9_]*)\}/g, (_match, key: string) => {
    if (key === IMPLICIT_PLAYER_PLACEHOLDER) return player;
    return values[key] ?? "";
  });
}

export function buildCustomCommand(def: CustomCommand): GameCommand {
  return defineGameCommand<Record<string, string>>({
    name: def.name,
    aliases: def.aliases,
    summary: def.summary,
    minRole: def.minRole,
    source: "custom",
    rateLimit: { windowMs: 60_000, max: 10 },
    usage: (prefix) => commandUsage(prefix, def.name, def.params),
    parseArgs: (rawArgs) => bindParams(def.params, tokenizeArgs(rawArgs)),
    run: async (ctx, values) => {
      const command = substitute(def.template, values, ctx.player.mcUsername);
      await ctx.runCommand(command);
      const message = def.response
        ? substitute(def.response, values, ctx.player.mcUsername)
        : `Ran ${ctx.prefix}${def.name}.`;
      await ctx.reply([BEACON_LABEL, text(message)]);
      return { summary: `custom ${def.name}` };
    },
  });
}

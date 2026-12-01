// `defineGameCommand` is the in-game analogue of `defineVerb`: it pairs an
// argument parser with an effect and folds them into a `GameCommand` whose
// parsed type never leaks past the command that owns it. The dispatcher only
// sees `execute`, which returns a structured outcome it can audit and relay.

import {
  CommandError,
  type CommandOutcome,
  type GameCommand,
  type GameCommandContext,
  type GameCommandRole,
  type GameCommandRunResult,
} from "./types.js";
import type { RateLimitSpec } from "../rate-limit.js";

export type ParsedArgs<A> = { ok: true; value: A } | { ok: false; error: string };

// A sane default: a handful of commands a minute per player. Commands that hit
// the world harder (or are cheaper) override it.
const DEFAULT_RATE_LIMIT: RateLimitSpec = { windowMs: 60_000, max: 15 };

export type GameCommandSpec<A> = {
  name: string;
  aliases?: readonly string[];
  summary: string;
  minRole: GameCommandRole;
  rateLimit?: RateLimitSpec;
  source?: "builtin" | "custom";
  usage: (prefix: string) => string;
  parseArgs: (rawArgs: string) => ParsedArgs<A>;
  run: (ctx: GameCommandContext, args: A) => Promise<GameCommandRunResult>;
};

export function defineGameCommand<A>(spec: GameCommandSpec<A>): GameCommand {
  return {
    name: spec.name,
    aliases: spec.aliases ?? [],
    summary: spec.summary,
    minRole: spec.minRole,
    rateLimit: spec.rateLimit ?? DEFAULT_RATE_LIMIT,
    source: spec.source ?? "builtin",
    usage: spec.usage,
    async execute(ctx, rawArgs): Promise<CommandOutcome> {
      const parsed = spec.parseArgs(rawArgs);
      if (!parsed.ok) return { status: "usage", message: parsed.error };
      try {
        const result = await spec.run(ctx, parsed.value);
        return { status: "ok", summary: result?.summary };
      } catch (err) {
        if (err instanceof CommandError) {
          return { status: "error", message: err.message, playerSafe: true };
        }
        const message = err instanceof Error ? err.message : String(err);
        return { status: "error", message, playerSafe: false };
      }
    },
  };
}

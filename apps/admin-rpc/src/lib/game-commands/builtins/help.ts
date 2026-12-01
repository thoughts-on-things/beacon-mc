// `!help` (aka `!commands`, `!?`) — list the commands the player may run, or
// explain one. Built entirely from the role-filtered descriptor list the
// dispatcher puts on the context, so it's always in sync with the registry and
// never names a command the player isn't allowed to see.

import { defineGameCommand } from "../define.js";
import { BEACON_LABEL, text } from "../reply.js";
import type { CommandDescriptor } from "../types.js";

function describe(c: CommandDescriptor): string {
  return `${c.usage}  —  ${c.summary}`;
}

export const helpCommand = defineGameCommand<{ target: string | null }>({
  name: "help",
  aliases: ["commands", "?"],
  summary: "List commands, or explain one",
  minRole: "player",
  rateLimit: { windowMs: 60_000, max: 12 },
  usage: (prefix) => `${prefix}help [command]`,
  parseArgs: (rawArgs) => {
    const first = rawArgs.trim().split(/\s+/)[0] ?? "";
    // Tolerate `!help !wp` by stripping any leading prefix punctuation.
    const target = first.replace(/^[^A-Za-z0-9_-]+/, "").toLowerCase();
    return { ok: true, value: { target: target || null } };
  },
  run: async (ctx, { target }) => {
    if (target) {
      const cmd = ctx.commands.find(
        (c) => c.name === target || c.aliases.includes(target),
      );
      if (!cmd) {
        await ctx.reply([
          BEACON_LABEL,
          text(`No command “${target}”. Try ${ctx.prefix}help.`),
        ]);
        return { summary: `help ${target} (unknown)` };
      }
      const parts = [BEACON_LABEL, text(`${cmd.usage}\n`, "white"), text(cmd.summary, "gray")];
      if (cmd.aliases.length > 0) {
        parts.push(
          text(`\nAliases: ${cmd.aliases.map((a) => `${ctx.prefix}${a}`).join(", ")}`, "dark_gray"),
        );
      }
      await ctx.reply(parts);
      return { summary: `help ${target}` };
    }

    // Group built-in vs custom only when there are custom commands to separate.
    const builtins = ctx.commands.filter((c) => c.source === "builtin");
    const customs = ctx.commands.filter((c) => c.source === "custom");
    const body =
      customs.length === 0
        ? ctx.commands.map(describe).join("\n")
        : [
            `Built-in\n${builtins.map(describe).join("\n")}`,
            `Custom\n${customs.map(describe).join("\n")}`,
          ].join("\n\n");

    await ctx.reply([
      BEACON_LABEL,
      text(`Commands (${ctx.commands.length})\n`, "white"),
      text(body, "gray"),
      text(`\nType ${ctx.prefix}help <command> for details.`, "dark_gray"),
    ]);
    return { summary: "help" };
  },
});

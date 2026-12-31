// Reads and changes the running world's game rules over the server console.
// The catalog and the naming rules live in @beacon/shared/game-rules.

import {
  GAME_RULES,
  gameRuleName,
  getGameRule,
  normalizeGameRuleValue,
  parseGameRuleReply,
  translateGameRuleValue,
  type GameRule,
  type GameRuleNaming,
} from "@beacon/shared/game-rules";

import type { CommandRunner } from "./server/index.js";

// Every version has this rule, under one name or the other.
const PROBE = getGameRule("keep_inventory")!;

// Ask the server instead of trusting the version string, which can be a
// snapshot or drift from what's running.
async function detectNaming(run: CommandRunner): Promise<GameRuleNaming> {
  for (const naming of ["current", "legacy"] as const) {
    const reply = await run(`gamerule ${gameRuleName(PROBE, naming)}`);
    if (parseGameRuleReply(reply) !== null) return naming;
  }
  throw new Error("The server didn't answer the gamerule command.");
}

/** Every catalog rule this server knows, with its value. */
export async function readGameRules(
  run: CommandRunner,
): Promise<{ id: string; value: string }[]> {
  const naming = await detectNaming(run);
  const rules: { id: string; value: string }[] = [];
  for (const rule of GAME_RULES) {
    const name = gameRuleName(rule, naming);
    if (!name) continue;
    const value = parseGameRuleReply(await run(`gamerule ${name}`));
    if (value !== null) {
      rules.push({ id: rule.id, value: translateGameRuleValue(rule, naming, value) });
    }
  }
  return rules;
}

const OTHER_DIMENSIONS = ["minecraft:the_nether", "minecraft:the_end"] as const;

/**
 * Set a rule and return the value the server confirmed. Paper-family servers
 * keep separate rules per dimension and the console speaks to the Overworld,
 * so `perDimension` repeats the change for the Nether and the End.
 */
export async function writeGameRule(
  run: CommandRunner,
  rule: GameRule,
  value: string,
  opts: { perDimension: boolean },
): Promise<string> {
  const wanted = normalizeGameRuleValue(rule, value);
  if (wanted === null) throw new Error(`"${value}" isn't a valid value for ${rule.label}.`);
  const naming = await detectNaming(run);
  const name = gameRuleName(rule, naming);
  if (!name) throw new Error(`This Minecraft version has no "${rule.label}" game rule.`);

  const command = `gamerule ${name} ${translateGameRuleValue(rule, naming, wanted)}`;
  const reply = await run(command);
  const saved = parseGameRuleReply(reply);
  if (saved === null) {
    throw new Error(`The server refused the change: ${reply.trim() || "no reply"}`);
  }
  if (opts.perDimension) {
    // A server can run without the Nether or the End, so a refusal is fine.
    for (const dimension of OTHER_DIMENSIONS) {
      await run(`execute in ${dimension} run ${command}`);
    }
  }
  return translateGameRuleValue(rule, naming, saved);
}

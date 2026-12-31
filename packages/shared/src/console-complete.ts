// The completion engine for the operator console. Pure and dependency-free so it
// runs in the browser as the operator types. Given a line + caret it returns a
// ranked list of suggestions for the token under the caret:
//
//   • verb position → command names (static catalog ∪ live `/help` harvest),
//     each annotated with its summary and Beacon's managed/dangerous flags.
//   • argument position → the catalog's enum for that slot (e.g. survival/…),
//     or the live player roster + target selectors for player/selector slots.
//   • a token starting with `@` → selectors + players anywhere, even on a
//     command the catalog has never heard of (so modded commands still help).

import { classifyConsoleCommand, consoleCommandVerb } from "./console.js";
import {
  CATALOG_COMMAND_NAMES,
  lookupCommandSpec,
  type Param,
} from "./console-catalog.js";
import { completionTarget } from "./console-tokens.js";
import {
  GAME_RULES,
  GAME_RULES_RENAMED_IN,
  gameRuleName,
} from "./game-rules.js";
import { compareMinecraftReleaseVersions } from "./minecraft-version.js";

export type CompletionKind =
  | "command"
  | "literal"
  | "player"
  | "selector"
  | "argument";

export type Completion = {
  // Text inserted in place of the active token.
  value: string;
  // What to show in the list (defaults to `value`).
  label: string;
  kind: CompletionKind;
  // One-line hint shown next to the suggestion.
  detail?: string;
  // Mirrors classifyConsoleCommand: state Beacon reconciles / high-impact verbs.
  managed?: boolean;
  dangerous?: boolean;
};

export type CompletionResult = {
  items: Completion[];
  // Span in the input that accepting a suggestion replaces.
  replaceStart: number;
  replaceEnd: number;
};

export type CompletionContext = {
  // Command names harvested from the live server (`/help`), names only. Covers
  // plugin/mod commands the static catalog can't know about.
  serverCommands?: readonly string[];
  // Known player names — online first, then recently-seen — for target args.
  players?: readonly string[];
  // The running Minecraft version, for names that changed between releases.
  version?: string | null;
};

// Vanilla target selectors. `@s` (self) is rarely meaningful from the console
// (no executing entity) but completes anyway for `execute as … run`.
const SELECTORS: { value: string; detail: string }[] = [
  { value: "@a", detail: "All players" },
  { value: "@p", detail: "Nearest player" },
  { value: "@r", detail: "Random player" },
  { value: "@e", detail: "All entities" },
  { value: "@s", detail: "Self" },
];

const MAX_ITEMS = 60;

// Case-insensitive prefix beats case-insensitive substring; ties broken
// alphabetically. Returns a sort rank (lower is better), or -1 for no match.
function matchRank(candidate: string, partial: string): number {
  if (partial === "") return 1;
  const c = candidate.toLowerCase();
  const q = partial.toLowerCase();
  if (c === q) return 0;
  if (c.startsWith(q)) return 1;
  const idx = c.indexOf(q);
  return idx === -1 ? -1 : 2 + idx / 100;
}

function rankAndTrim<T>(
  items: readonly T[],
  partial: string,
  text: (item: T) => string,
): T[] {
  // Stable sort by rank only: equal-rank items keep their input order, which is
  // meaningful (enum options in catalog order, players online-first).
  return items
    .map((item, i) => ({ item, i, rank: matchRank(text(item), partial) }))
    .filter((x) => x.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .slice(0, MAX_ITEMS)
    .map((x) => x.item);
}

function selectorAndPlayerItems(
  partial: string,
  players: readonly string[],
): Completion[] {
  const sel: Completion[] = SELECTORS.map((s) => ({
    value: s.value,
    label: s.value,
    kind: "selector" as const,
    detail: s.detail,
  }));
  const pl: Completion[] = players.map((name) => ({
    value: name,
    label: name,
    kind: "player" as const,
    detail: "Player",
  }));
  // Selectors match on the full partial (`@a`); player names match with any
  // leading `@` stripped, so pressing `@` opens a target menu of both and
  // picking a name swaps the `@` for the bare username.
  const playerPartial = partial.startsWith("@") ? partial.slice(1) : partial;
  return [
    ...rankAndTrim(sel, partial, (c) => c.value),
    ...rankAndTrim(pl, playerPartial, (c) => c.value),
  ].slice(0, MAX_ITEMS);
}

function verbCompletions(
  partial: string,
  serverCommands: readonly string[],
): Completion[] {
  const names = new Set<string>(CATALOG_COMMAND_NAMES);
  for (const name of serverCommands) names.add(name.toLowerCase());

  const items: Completion[] = [...names].map((name) => {
    const spec = lookupCommandSpec(name);
    const cls = classifyConsoleCommand(name);
    return {
      value: name,
      label: name,
      kind: "command" as const,
      detail: spec?.summary ?? (serverCommands.length ? "Server command" : undefined),
      managed: cls.managedNote !== null,
      dangerous: cls.dangerous,
    };
  });
  return rankAndTrim(items, partial, (c) => c.value);
}

// The rules as this version names them. An unknown version gets today's names.
function gameRuleCompletions(partial: string, version: string | null | undefined): Completion[] {
  const cmp = compareMinecraftReleaseVersions(version ?? "", GAME_RULES_RENAMED_IN);
  const naming = cmp !== null && cmp < 0 ? "legacy" : "current";
  const items = GAME_RULES.flatMap((rule): Completion[] => {
    const name = gameRuleName(rule, naming);
    return name ? [{ value: name, label: name, kind: "literal", detail: rule.label }] : [];
  });
  return rankAndTrim(items, partial, (c) => c.value);
}

function paramCompletions(
  param: Param,
  prevToken: string,
  partial: string,
  ctx: CompletionContext,
): Completion[] {
  const players = ctx.players ?? [];
  if (param.type === "gamerule") return gameRuleCompletions(partial, ctx.version);
  if (param.type === "player" || param.type === "selector" || param.type === "entity") {
    const items = selectorAndPlayerItems(partial, param.type === "selector" ? [] : players);
    return items.map((it) => ({ ...it, detail: it.detail ?? param.name }));
  }
  if (param.type === "enum") {
    const options =
      param.options ??
      (param.optionsByPrev ? param.optionsByPrev[prevToken.toLowerCase()] : undefined) ??
      [];
    const items: Completion[] = options.map((opt) => ({
      value: opt,
      label: opt,
      kind: "literal" as const,
      detail: param.name,
    }));
    return rankAndTrim(items, partial, (c) => c.value);
  }
  return [];
}

export function getCompletions(
  input: string,
  caret: number,
  ctx: CompletionContext = {},
): CompletionResult {
  const players = ctx.players ?? [];
  const target = completionTarget(input, caret);
  const empty: CompletionResult = {
    items: [],
    replaceStart: target.replaceStart,
    replaceEnd: target.replaceEnd,
  };

  // Completing the verb.
  if (target.activeIndex === 0) {
    const partial = target.partial.replace(/^\//, "");
    return { ...empty, items: verbCompletions(partial, ctx.serverCommands ?? []) };
  }

  // A token the operator started with `@`: offer selectors + players regardless
  // of which command it is — the catalog can't know every modded command, but a
  // selector is a selector everywhere.
  if (target.partial.startsWith("@")) {
    return { ...empty, items: selectorAndPlayerItems(target.partial, players) };
  }

  const verb = consoleCommandVerb(target.tokens[0] ?? "");
  const spec = lookupCommandSpec(verb);
  if (!spec || !spec.params) return empty;

  // Which parameter slot is the caret on? activeIndex 1 is the first param.
  const paramIndex = target.activeIndex - 1;
  const param = spec.params[paramIndex];
  if (!param) return empty;

  const prevToken = target.tokens[target.activeIndex - 1] ?? "";
  return {
    ...empty,
    items: paramCompletions(param, prevToken, target.partial, ctx),
  };
}

// The single best inline suggestion (for ghost-text), if the active token is a
// strict prefix of exactly the front-runner. Returns the *remainder* to append
// after the caret, or "" when there's nothing safe to ghost.
export function ghostSuffix(
  input: string,
  caret: number,
  ctx: CompletionContext = {},
): string {
  const { items, replaceStart, replaceEnd } = getCompletions(input, caret, ctx);
  if (items.length === 0) return "";
  const active = input.slice(replaceStart, replaceEnd);
  if (active === "") return "";
  const best = items[0]!.value;
  const lower = best.toLowerCase();
  const activeLower = active.toLowerCase();
  if (lower === activeLower || !lower.startsWith(activeLower)) return "";
  return best.slice(active.length);
}

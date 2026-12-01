// Harvests the live command vocabulary from the running server so the console's
// autocomplete knows about plugin/mod commands, not just the static vanilla
// catalog. There is no RCON verb for "list commands" (RCON can't expose the
// Brigadier tree the in-game client tab-completes against), so we do the next
// best thing: run `/help` and scrape the command names out of the reply.
//
// `/help` shape varies by loader:
//   • vanilla / Fabric / Forge walk the server command dispatcher and print one
//     `/command …` usage per line — this captures mod commands too.
//   • Bukkit/Paper print a *paginated* index (`page 1 of N`); we follow the
//     pages (bounded) and merge, so plugin commands show up there as well.
//
// The result is cached for a few minutes: the command vocabulary is effectively
// static at runtime, so polling clients never re-hit the server.

import { rconExecOrUnavailable } from "./rcon.js";

export type CommandHarvest = {
  commands: string[];
  available: boolean;
  at: number | null;
  // True only when this call actually queried the server (cache miss), so the
  // caller knows it just emitted a burst of `[Rcon]` `/help` output to the log.
  queried: boolean;
};

type RconExec = (command: string) => Promise<string>;

// Command vocab barely changes at runtime; a long TTL keeps RCON quiet.
const HARVEST_TTL_MS = 5 * 60_000;
// Bound the page-walk on chatty Bukkit help indexes.
const MAX_EXTRA_PAGES = 25;
const MAX_COMMANDS = 500;

// First `/command` token on a help line. Allows an optional `plugin:` namespace.
const HELP_LINE_RE = /^\/([a-z0-9_.-]+(?::[a-z0-9_.-]+)?)/i;
const PAGE_COUNT_RE = /page\s+\d+\s+of\s+(\d+)/i;

// Pull command names out of one `/help` reply. Namespaced commands contribute
// both the full `plugin:cmd` and the bare `cmd` (operators can type either).
export function parseHelpCommands(reply: string): string[] {
  const names = new Set<string>();
  for (const rawLine of reply.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("/")) continue;
    const m = HELP_LINE_RE.exec(line);
    if (!m) continue;
    const token = m[1]!.toLowerCase();
    names.add(token);
    const colon = token.indexOf(":");
    if (colon >= 0) names.add(token.slice(colon + 1));
  }
  return [...names];
}

// Total page count from a Bukkit-style "page X of N" header, or 1 if absent
// (vanilla help isn't paginated).
export function parseHelpPageCount(reply: string): number {
  const m = PAGE_COUNT_RE.exec(reply);
  if (!m) return 1;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

let cache: { at: number; commands: string[] } | null = null;

export function _resetHarvestCacheForTests(): void {
  cache = null;
}

export async function harvestServerCommands(
  exec: RconExec = rconExecOrUnavailable,
  now: () => number = Date.now,
): Promise<CommandHarvest> {
  const t = now();
  if (cache && t - cache.at < HARVEST_TTL_MS) {
    return { commands: cache.commands, available: true, at: cache.at, queried: false };
  }

  try {
    const first = await exec("help");
    const names = new Set(parseHelpCommands(first));
    const pages = Math.min(parseHelpPageCount(first) - 1, MAX_EXTRA_PAGES);
    for (let page = 2; page <= 1 + pages; page++) {
      const reply = await exec(`help ${page}`);
      for (const name of parseHelpCommands(reply)) names.add(name);
    }
    const commands = [...names].sort().slice(0, MAX_COMMANDS);
    cache = { at: t, commands };
    return { commands, available: true, at: t, queried: true };
  } catch {
    // Server unreachable or `/help` failed. Serve the last good harvest if we
    // have one (marked stale); otherwise nothing — the client falls back to its
    // static catalog.
    if (cache) {
      return { commands: cache.commands, available: false, at: cache.at, queried: true };
    }
    return { commands: [], available: false, at: null, queried: true };
  }
}

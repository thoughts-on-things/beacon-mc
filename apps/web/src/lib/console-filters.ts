// Client-side filtering for the console feed: a free-text search plus a
// single-select source/level facet. Pure so it's unit-tested and cheap to run
// over the in-memory log on every keystroke.

import { stripMinecraftFormatting } from "@beacon/shared/console-format";
import type { ConsoleLine } from "./console";

export type ConsoleFilter = "all" | "commands" | "server" | "warn" | "error";

export const CONSOLE_FILTERS: { value: ConsoleFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "commands", label: "Commands" },
  { value: "server", label: "Server" },
  { value: "warn", label: "Warnings" },
  { value: "error", label: "Errors" },
];

export function matchesFilter(line: ConsoleLine, filter: ConsoleFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "commands":
      return line.source === "command" || line.source === "reply";
    case "server":
      return line.source === "server";
    case "warn":
      return line.level === "warn";
    case "error":
      return line.level === "error";
  }
}

export function matchesQuery(line: ConsoleLine, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const haystack = `${stripMinecraftFormatting(line.message)} ${line.actorName ?? ""}`;
  return haystack.toLowerCase().includes(q);
}

export function filterConsole(
  log: ConsoleLine[],
  filter: ConsoleFilter,
  query: string,
): ConsoleLine[] {
  if (filter === "all" && query.trim() === "") return log;
  return log.filter((l) => matchesFilter(l, filter) && matchesQuery(l, query));
}

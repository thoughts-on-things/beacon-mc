"use client";

import * as React from "react";
import {
  fetchConsoleCatalog,
  type ConsoleCatalog,
} from "@/lib/actions/console";

// How often to refresh the live half of the catalog. The command vocabulary is
// cached server-side for minutes, and the roster only matters for target args,
// so a relaxed interval keeps this cheap.
const REFRESH_MS = 60_000;

export type ConsoleCatalogState = {
  // Live command names harvested from the server (plugin/mod commands).
  serverCommands: string[];
  // Online players first, then recently-seen, deduped — for target args.
  players: string[];
  // The most recent successful fetch, or null before the first / on failure.
  meta: ConsoleCatalog | null;
};

const EMPTY: ConsoleCatalogState = {
  serverCommands: [],
  players: [],
  meta: null,
};

function shape(catalog: ConsoleCatalog): ConsoleCatalogState {
  const players: string[] = [];
  const seen = new Set<string>();
  for (const name of [...catalog.onlinePlayers, ...catalog.recentPlayers]) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    players.push(name);
  }
  return { serverCommands: catalog.serverCommands, players, meta: catalog };
}

// Polls console.catalog and shapes it into the completion context the command
// input consumes. Holds the last good value across refreshes so autocomplete
// never flickers empty mid-session.
export function useConsoleCatalog(): ConsoleCatalogState {
  const [state, setState] = React.useState<ConsoleCatalogState>(EMPTY);

  React.useEffect(() => {
    let active = true;
    const load = async () => {
      const catalog = await fetchConsoleCatalog();
      if (active && catalog) setState(shape(catalog));
    };
    void load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  return state;
}

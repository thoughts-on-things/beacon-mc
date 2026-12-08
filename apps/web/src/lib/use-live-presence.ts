"use client";

import * as React from "react";

import { usePoll } from "./use-poll";
import type { ServerPresence } from "@beacon/shared/server-presence";

// Polls the shared /api/live snapshot for presence — the server-sampled roster
// that carries player vitals (health, XP, dimension) and persists idle players
// that Vantage's position-only live feed drops. Seeded from a server render so
// the first paint already has data.
const POLL_INTERVAL_MS = 5000;

export function useLivePresence(initial: ServerPresence): ServerPresence {
  const [presence, setPresence] = React.useState(initial);
  usePoll(
    async () => {
      try {
        const res = await fetch("/api/live", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { presence?: ServerPresence };
        if (data.presence) setPresence(data.presence);
      } catch {
        /* transient — keep the last known snapshot */
      }
    },
    POLL_INTERVAL_MS,
    { immediate: false },
  );
  return presence;
}

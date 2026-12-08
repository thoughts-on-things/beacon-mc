// World-health telemetry sampled from the Minecraft server's console —
// tick rate plus the in-game clock: surfaced on the home "World pulse"
// card. Mirrors the server-presence module's shape: `available` is the
// server-reachable flag, and every metric is independently nullable so a
// partial read still yields a typed result instead of throwing.

import type { ServerTps } from "./server-performance.js";

export type WorldPulseTps = ServerTps;

export type WorldPulse = {
  /** ISO timestamp this sample was taken. */
  checkedAt: string;
  /** The server answered for this sample. When false, every metric below is null. */
  available: boolean;
  /** Legacy Java is intentionally suspended; metrics resume on player join. */
  sleeping?: boolean;
  /**
   * Whether the live loader reports tick rate (the `tickMetrics` loader
   * capability: Paper's `tps` command). Vanilla and the mod loaders don't
   * have it. When false, `tps` is null because the loader can't report it,
   * not because the server is down; the clock fields still populate. Callers render
   * an "unavailable on this loader" state rather than a bare dash.
   */
  tpsSupported: boolean;
  /** Human-facing label of the live loader (e.g. "Paper", "Fabric"). */
  loaderLabel: string;
  tps: WorldPulseTps | null;
  /** In-game clock in ticks, 0–23999 (0 = 06:00, 6000 = noon). */
  dayTime: number | null;
  /** Total in-game days elapsed since world creation. */
  dayNumber: number | null;
  error: string | null;
};

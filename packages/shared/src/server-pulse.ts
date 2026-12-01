// World-health telemetry sampled from the Minecraft server over RCON —
// tick rate plus the in-game clock: surfaced on the home "World pulse"
// card. Mirrors the server-presence module's shape: `available` is the
// RCON-reachable flag, and every metric is independently nullable so a
// partial RCON read still yields a typed result instead of throwing.

export type WorldPulseTps = {
  /** Ticks/sec averaged over the last 1 / 5 / 15 minutes. 20 is healthy. */
  m1: number;
  m5: number;
  m15: number;
};

export type WorldPulse = {
  /** ISO timestamp this sample was taken. */
  checkedAt: string;
  /** RCON answered for this sample. When false, every metric below is null. */
  available: boolean;
  /** Legacy Java is intentionally suspended; metrics resume on player join. */
  sleeping?: boolean;
  /**
   * Whether the live loader implements the `tps` RCON command. `tps` is a
   * Paper(Bukkit-API) extension: vanilla and the mod loaders don't have
   * it. When false, `tps` is null because the loader can't report it, not
   * because RCON is down; the clock fields still populate. Callers render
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

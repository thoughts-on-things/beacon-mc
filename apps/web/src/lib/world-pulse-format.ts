// Pure formatters for World Pulse telemetry: the in-game clock and TPS colour
// grading. Shared by the home World Pulse card and the /map sidebar so both
// render the same data identically.

// In-game tick (0–23999) → wall-clock label. Tick 0 is 06:00.
export function formatMcTime(ticks: number): string {
  const minutes = Math.floor((ticks / 24_000) * 24 * 60 + 6 * 60) % (24 * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function mcPhase(ticks: number): string {
  if (ticks < 11_000) return "Day";
  if (ticks < 13_000) return "Dusk";
  if (ticks < 22_000) return "Night";
  return "Dawn";
}

// TPS colour grades against the accent palette: >=19 healthy green,
// 17–19 amber, <17 red.
export function tpsToneClass(tps: number | undefined): string {
  if (tps == null) return "text-text-muted";
  if (tps >= 19) return "text-accent-foreground";
  if (tps >= 17) return "text-warning";
  return "text-destructive";
}

export function tpsBarClass(tps: number): string {
  if (tps >= 19) return "bg-primary";
  if (tps >= 17) return "bg-warning";
  return "bg-destructive";
}

// Presentation helpers for live player vitals (health / hunger / XP /
// dimension). Shared by the home presence roster and the player-profile
// live-status card so the two readouts never drift.

const DIMENSION_LABELS: Record<string, string> = {
  overworld: "Overworld",
  the_nether: "Nether",
  the_end: "The End",
};

export function formatDimension(id: string): string {
  return (
    DIMENSION_LABELS[id] ??
    id
      .split("_")
      .map((word) => (word ? word[0]!.toUpperCase() + word.slice(1) : word))
      .join(" ")
  );
}

// Minecraft shows health and hunger as 10 hearts / 10 drumsticks: the raw
// 0–20 value halved, to half-step granularity.
export function formatHalves(value: number): string {
  const halves = Math.round(value) / 2;
  return Number.isInteger(halves) ? String(halves) : halves.toFixed(1);
}

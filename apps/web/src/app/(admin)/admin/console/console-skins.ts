// Operator-selectable terminal skins. Each one only re-tints the feed surface,
// composed from existing tokens via color-mix (the same technique the Button and
// Input primitives use) — no new hex, no glassmorphism, just a different mood
// for the slot the output sits in.

export type ConsoleSkin = "night" | "command-block" | "slate";

export const CONSOLE_SKINS: { id: ConsoleSkin; label: string }[] = [
  { id: "night", label: "Night" },
  { id: "command-block", label: "Command Block" },
  { id: "slate", label: "Slate" },
];

export const DEFAULT_SKIN: ConsoleSkin = "night";

export const CONSOLE_SKIN_IDS: readonly ConsoleSkin[] = CONSOLE_SKINS.map(
  (s) => s.id,
);

export const SKIN_PANE_CLASS: Record<ConsoleSkin, string> = {
  night: "bg-background/70",
  "command-block":
    "bg-[color-mix(in_oklab,var(--color-mc-grass-dark)_14%,var(--color-background))]",
  slate:
    "bg-[color-mix(in_oklab,var(--color-mc-stone)_10%,var(--color-background))]",
};

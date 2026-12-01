import type { McColor } from "@beacon/shared/console-format";

// Vanilla `§` colour → Tailwind utility backed by the `--color-mcf-*` tokens in
// globals.css. Literal class strings so Tailwind's scanner emits them. Custom
// `§x` hex colours aren't in this map; the renderer applies those inline (a
// data-driven value, like a user-chosen colour — not a design decision).
export const MC_COLOR_CLASS: Record<McColor, string> = {
  black: "text-mcf-black",
  dark_blue: "text-mcf-dark-blue",
  dark_green: "text-mcf-dark-green",
  dark_aqua: "text-mcf-dark-aqua",
  dark_red: "text-mcf-dark-red",
  dark_purple: "text-mcf-dark-purple",
  gold: "text-mcf-gold",
  gray: "text-mcf-gray",
  dark_gray: "text-mcf-dark-gray",
  blue: "text-mcf-blue",
  green: "text-mcf-green",
  aqua: "text-mcf-aqua",
  red: "text-mcf-red",
  light_purple: "text-mcf-light-purple",
  yellow: "text-mcf-yellow",
  white: "text-mcf-white",
};

const KNOWN = new Set(Object.keys(MC_COLOR_CLASS));

export function isNamedMcColor(color: string): color is McColor {
  return KNOWN.has(color);
}

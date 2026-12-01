// The performance console's chart palette — the one place this surface's
// data-viz colors live. Literals rather than `var(--color-*)` because they
// feed SVG paint attributes and hex-alpha composition (`${C.accent}66`),
// where CSS custom properties can't reach. Each entry mirrors (or is a
// deliberately chart-lit variant of) a theme.css token; if a token value
// changes, update the mirror here in the same commit.
export const C = {
  accent: "#46c97a", // --accent
  diamond: "#5edfff", // chart-lit --color-mc-diamond
  gold: "#f5c542", // chart-lit --color-mc-gold
  lapis: "#6b8af0", // chart-lit --color-mc-lapis
  xp: "#95e63a", // chart-lit --color-mc-xp
  danger: "#e76a4b", // --danger
  warn: "#f2b53c", // --warn
  faint: "#877d6a", // --text-faint
  text: "#f5efe3", // --text-primary
  line: "rgba(210,190,150,0.10)", // --line-rgb hairline tint for grids/axes
  tooltipBg: "rgba(16,15,12,0.94)", // --bg-base at 94% for hover tooltips
  nether: "#e76a4b", // --color-mc-redstone (dimension key color)
  end: "#5470d9", // --color-mc-lapis (dimension key color)
} as const;

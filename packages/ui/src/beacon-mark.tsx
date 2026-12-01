import { cn } from "./cn";

/**
 * Beacon brand mark. The "ziggurat" glyph: a stepped pyramid pedestal topped
 * by a short light beam. Drawn from a 16x16 ASCII grid into crisp 1px SVG
 * rects so it stays sharp at any size.
 *
 * The empty top/bottom padding rows are trimmed from the viewBox so the glyph
 * fills its box. Every Beacon surface (the per-beacon `web` app, the public
 * `atlas`) renders this same grid: keep app-level favicons mirrored from it.
 */
const GRID = [
  "................",
  ".......LL.......",
  ".......LL.......",
  "......LLLL......",
  ".....MMMMMM.....",
  ".....GGGGGG.....",
  "....MGGGGGGM....",
  "....GGGGGGGG....",
  "...MGGGGGGGGM...",
  "...DDDDDDDDDD...",
  "..MDDDDDDDDDDM..",
  "..DDDDDDDDDDDD..",
  ".MDDDDDDDDDDDDM.",
  ".EEEEEEEEEEEEEE.",
  "................",
  "................",
];

// Fixed brand green ramp, aligned to the Overworld grass primary. L = beam-tip
// light, G = primary green, M = mid green, D = deep-green pedestal, E =
// accent-deep base shadow.
const PALETTE: Record<string, string> = {
  L: "#dff7e6",
  G: "#46c97a",
  M: "#34a862",
  D: "#237846",
  E: "#16432a",
};

// Filled rows span y=1..13: trim the empty padding rows from the viewBox.
const VIEW_Y = 1;
const VIEW_H = 13;
const GRID_W = 16;

const RECTS = GRID.flatMap((row, y) =>
  [...row].flatMap((ch, x) =>
    PALETTE[ch] ? [{ x, y, fill: PALETTE[ch], key: `${x}-${y}` }] : [],
  ),
);

interface BeaconMarkProps {
  /** Rendered width in px. Height scales to the trimmed glyph ratio. */
  size?: number;
  className?: string;
  /** Accessible label. Omit to render the mark as decorative (aria-hidden). */
  title?: string;
}

export function BeaconMark({ size = 28, className, title }: BeaconMarkProps) {
  return (
    <svg
      viewBox={`0 ${VIEW_Y} ${GRID_W} ${VIEW_H}`}
      width={size}
      height={(size * VIEW_H) / GRID_W}
      shapeRendering="crispEdges"
      className={cn("block shrink-0 [image-rendering:pixelated]", className)}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      xmlns="http://www.w3.org/2000/svg"
    >
      {RECTS.map((r) => (
        <rect key={r.key} x={r.x} y={r.y} width={1} height={1} fill={r.fill} />
      ))}
    </svg>
  );
}

interface WordmarkProps {
  className?: string;
}

/**
 * The "beacon" wordmark: set in the display grotesque (Bricolage, extra-bold).
 * Pairs with `<BeaconMark>` in a lockup; the mark carries the brand glow on
 * hover. (No sparkle/dot accent: it was deliberately retired from the wordmark.)
 */
export function Wordmark({ className }: WordmarkProps) {
  return (
    <span
      className={cn("font-display text-[1.05em] font-extrabold leading-none", className)}
    >
      beacon
    </span>
  );
}

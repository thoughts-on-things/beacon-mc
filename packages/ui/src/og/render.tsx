import type { ReactElement } from "react";
import {
  COASTLINE_LINES,
  COUNTRY_BORDER_LINES,
  GRATICULE_LINES,
  geoLinesToPath,
  projectGlobe,
} from "../globe/earth-geometry";

/**
 * Shared rendering kit for Beacon's social cards (`opengraph-image` /
 * `/api/og` routes), used by both the `atlas` and `web` apps.
 *
 * Everything here renders through Satori (next/og), which supports only a
 * subset of CSS and inline SVG — so the visuals are built from flexbox, solid
 * fills, CSS radial gradients, and hand-projected SVG circles. No filters, no
 * SVG gradients, no background-clip.
 *
 * The centrepiece is {@link OgGlobe}: the same dotted earth as the live
 * `LiveEarth` hero, frozen to a static orthographic projection so a shared
 * link shows the recognisable Beacon globe — optionally framed on one pin.
 *
 * Font loading is intentionally *not* here: each app reads its own
 * `public/fonts` and registers the faces as "Pixelify" / "Inter" on the
 * `ImageResponse`, which is the family these components reference.
 */

// ── Brand palette (mirrors packages/ui/src/theme.css) ──────────────────────
export const OG = {
  bg: "#100f0c",
  panel: "#1b1813",
  text: "#f5efe3",
  textSecondary: "#d8cfbf",
  textMuted: "#b3a892",
  textFaint: "#877d6a",
  accent: "#46c97a",
  accentStrong: "#5bd98c",
  accentLight: "#dff7e6",
  accentDeep: "#237846",
  line: "rgba(210,190,150,0.12)",
  lineStrong: "rgba(210,190,150,0.2)",
} as const;

export const OG_SIZE = { width: 1200, height: 630 } as const;
export const OG_CONTENT_TYPE = "image/png";

// Crawlers cache aggressively. 1h fresh + 1d stale-while-revalidate.
export const OG_CACHE_CONTROL =
  "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400";

// ── Globe ────────────────────────────────────────────────────────────────────
export interface GlobeView {
  /** Latitude the globe is tipped to face (maps to the canvas globe's pitch). */
  lat: number;
  /** Longitude the globe is rotated to face (the canvas globe's yaw). */
  lon: number;
  /** Pixel centre of the sphere on the 1200×630 canvas. */
  cx: number;
  cy: number;
  /** Sphere radius in px. */
  r: number;
}

export interface GlobePin {
  lat: number;
  lon: number;
  /** Accent colour for the pin glow + frame. */
  color?: string;
}

export interface OgGlobeOptions {
  view: GlobeView;
  pin?: GlobePin;
  /** Accent for the atmosphere rim + glow. Defaults to the brand green. */
  accent?: string;
}

const PITCH_LIMIT = 80;

/**
 * The Beacon globe, rendered statically to match the live `LiveEarth` canvas:
 * a blue ocean sphere with the same coastline + country-border linework and a
 * faint lat/long graticule (all projected through the shared `projectGlobe`),
 * an accent atmosphere rim, and a lit square pin for the framed beacon.
 *
 * No terrain fill — exactly like the live globe, the only mark on the surface
 * is a beacon.
 */
export function OgGlobe({
  view,
  pin,
  accent = OG.accent,
}: OgGlobeOptions): ReactElement {
  const { cx, cy, r } = view;
  // The canvas globe yaws by `lon` and pitches by `lat`; mirror that here so a
  // beacon framed at (lat, lon) lands dead-centre on the visible hemisphere.
  const lonOff = view.lon;
  const pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, view.lat));

  // Same culling thresholds as the live globe's `strokeGeoLines` calls.
  const graticule = geoLinesToPath(GRATICULE_LINES, lonOff, pitch, cx, cy, r, 0);
  const coast = geoLinesToPath(COASTLINE_LINES, lonOff, pitch, cx, cy, r, 0.08);
  const borders = geoLinesToPath(COUNTRY_BORDER_LINES, lonOff, pitch, cx, cy, r, 0.14);

  const pp = pin ? projectGlobe(pin.lat, pin.lon, lonOff, pitch, cx, cy, r) : null;
  const pinVisible = pp != null && pp.z > 0.05;
  const pinColor = pin?.color ?? OG.accent;
  const sz = Math.max(9, r * 0.05);

  const box = (r + 64) * 2;
  const left = cx - r - 64;
  const top = cy - r - 64;

  return (
    <div
      style={{
        position: "absolute",
        display: "flex",
        left,
        top,
        width: box,
        height: box,
      }}
    >
      {/* Atmosphere glow — soft accent halo hugging the disk (CSS radial). */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: `radial-gradient(circle at 50% 50%, ${rgba(accent, 0.14)} 0%, ${rgba(accent, 0.05)} 46%, transparent 60%)`,
        }}
      />
      {/* Ocean sphere — the same blue radial body as the live globe, lit from
          the upper-left. */}
      <div
        style={{
          position: "absolute",
          left: cx - r - left,
          top: cy - r - top,
          width: r * 2,
          height: r * 2,
          borderRadius: 9999,
          background:
            "radial-gradient(circle at 37% 31%, #24415a 0%, #132a3c 48%, #0b1826 78%, #060b13 100%)",
        }}
      />
      <svg
        width={box}
        height={box}
        viewBox={`${left} ${top} ${box} ${box}`}
        xmlns="http://www.w3.org/2000/svg"
      >
        {/* Graticule. */}
        <path
          d={graticule}
          fill="none"
          stroke="rgba(120,160,200,0.11)"
          strokeWidth={0.9}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Country borders, then coastlines on top (the silhouette). */}
        <path
          d={borders}
          fill="none"
          stroke="rgba(195,224,220,0.20)"
          strokeWidth={0.9}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={coast}
          fill="none"
          stroke="rgba(195,224,220,0.55)"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Accent atmosphere rim at the limb. */}
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke={rgba(accent, 0.22)}
          strokeWidth={1.4}
        />
        {/* Framed beacon: a lit, white-cored square exactly like the highlighted
            pin on the live globe. */}
        {pinVisible ? (
          <g>
            <circle cx={pp!.x} cy={pp!.y} r={sz * 2.6} fill={rgba(pinColor, 0.16)} />
            <circle cx={pp!.x} cy={pp!.y} r={sz * 1.5} fill={rgba(pinColor, 0.4)} />
            <rect
              x={pp!.x - sz / 2}
              y={pp!.y - sz / 2}
              width={sz}
              height={sz}
              fill="#ffffff"
            />
            <rect
              x={pp!.x - sz / 2 - 1.4}
              y={pp!.y - sz / 2 - 1.4}
              width={sz + 2.8}
              height={sz + 2.8}
              fill="none"
              stroke={pinColor}
              strokeWidth={2}
            />
          </g>
        ) : null}
      </svg>
    </div>
  );
}

// ── Brand mark ───────────────────────────────────────────────────────────────
// The Beacon ziggurat, mirrored from packages/ui/src/beacon-mark.tsx so the
// card carries the real logo rather than a stand-in square.
const MARK_GRID = [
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
];
const MARK_PALETTE: Record<string, string> = {
  L: "#dff7e6",
  G: "#46c97a",
  M: "#34a862",
  D: "#237846",
  E: "#16432a",
};

export function OgMark({ size = 40 }: { size?: number }): ReactElement {
  const unit = size / 16;
  const rects = MARK_GRID.flatMap((row, y) =>
    [...row].flatMap((ch, x) =>
      MARK_PALETTE[ch]
        ? [
            <rect
              key={`${x}-${y}`}
              x={(x * unit).toFixed(2)}
              y={(y * unit).toFixed(2)}
              width={unit.toFixed(2)}
              height={unit.toFixed(2)}
              fill={MARK_PALETTE[ch]}
            />,
          ]
        : [],
    ),
  );
  return (
    <svg
      width={size}
      height={(size * 13) / 16}
      viewBox={`0 ${unit} ${size} ${13 * unit}`}
      xmlns="http://www.w3.org/2000/svg"
    >
      {rects}
    </svg>
  );
}

// ── Frame chrome ─────────────────────────────────────────────────────────────
/** Outer card: base colour, ambient brand glows, and a faint pixel grid —
 *  the same atmosphere as the app backgrounds. */
export function OgFrame({ children }: { children: React.ReactNode }): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        position: "relative",
        width: "100%",
        height: "100%",
        backgroundColor: OG.bg,
        overflow: "hidden",
      }}
    >
      {/* Green wash, top-centre. */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            "radial-gradient(980px 540px at 50% -180px, rgba(70,201,122,0.12), transparent 70%)",
        }}
      />
      {/* Blue accent, upper-right. */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            "radial-gradient(720px 420px at 92% -4%, rgba(94,200,232,0.08), transparent 65%)",
        }}
      />
      {/* Pixel grid. */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage:
            "linear-gradient(rgba(210,190,150,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(210,190,150,0.035) 1px, transparent 1px)",
          backgroundSize: "26px 26px",
        }}
      />
      {children}
    </div>
  );
}

/** The brand lockup (mark + wordmark) used in card headers. */
export function OgWordmark({ label = "BEACON" }: { label?: string }): ReactElement {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <OgMark size={34} />
      <span
        style={{
          fontFamily: "Pixelify",
          fontSize: 26,
          color: OG.text,
          letterSpacing: 4,
        }}
      >
        {label}
      </span>
    </div>
  );
}

/** A small pill chip (eyebrow / status). */
export function OgChip({
  children,
  color = OG.accent,
}: {
  children: React.ReactNode;
  color?: string;
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 16px",
        backgroundColor: rgba(color, 0.12),
        border: `1px solid ${rgba(color, 0.35)}`,
        borderRadius: 2,
        color: tint(color),
        fontFamily: "Pixelify",
        fontSize: 14,
        letterSpacing: 3,
      }}
    >
      {children}
    </div>
  );
}

// ── helpers ──────────────────────────────────────────────────────────────────
/** Apply an alpha to a #rrggbb colour. */
export function rgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** A pale, legible tint of an accent for chip text. */
function tint(hex: string): string {
  const h = hex.replace("#", "");
  const mix = (c: number) => Math.round(c + (255 - c) * 0.55);
  const r = mix(parseInt(h.slice(0, 2), 16));
  const g = mix(parseInt(h.slice(2, 4), 16));
  const b = mix(parseInt(h.slice(4, 6), 16));
  return `rgb(${r},${g},${b})`;
}

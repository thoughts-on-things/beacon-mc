"use client";

// SVG chart primitives for the performance console, ported from the design
// prototype into typed, null-aware React. All pure presentational: they take
// numbers and draw. Colours come in as hex props (sourced from theme tokens by
// the panels) so a single component serves every metric. Motion (the pulsing
// "now" dot) rides the theme's `pixel-pulse` keyframe, which is already
// reduced-motion gated in theme.css.

import * as React from "react";

import { C } from "./palette";

/* ── formatters ────────────────────────────────────────────────────────── */
export const fmt = {
  int: (v: number) => Math.round(v).toLocaleString(),
  ms: (v: number) => `${v < 100 ? v.toFixed(1) : Math.round(v)} ms`,
  pct: (v: number) => `${Math.round(v)}%`,
  tps: (v: number) => v.toFixed(1),
  /** bytes → human size */
  bytes: (v: number) => {
    if (v < 1024) return `${Math.round(v)} B`;
    const u = ["KB", "MB", "GB", "TB"];
    let n = v / 1024;
    let i = 0;
    while (n >= 1024 && i < u.length - 1) {
      n /= 1024;
      i += 1;
    }
    return `${n >= 10 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`;
  },
  /** bytes/sec → throughput */
  rate: (v: number) => {
    if (v < 1024) return `${Math.round(v)} B/s`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(0)} KB/s`;
    return `${(v / 1024 / 1024).toFixed(1)} MB/s`;
  },
  clock: (t: number) =>
    new Date(t).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }),
};

export function relTime(t: number): string {
  const diff = Date.now() - t;
  if (diff < 60_000) return `${Math.max(1, Math.round(diff / 1000))}s ago`;
  const m = Math.round(diff / 60_000);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function uptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/* ── StreamChart ───────────────────────────────────────────────────────────
 * Zone-coloured area+line time series. Values past the threshold are tinted
 * red and the line turns red where it crosses. Null points are skipped so a
 * gap in a metric reads as a gap, not a fabricated zero. */
type StreamPoint = { t: number; v: number | null };

export function StreamChart({
  data,
  domain,
  threshold,
  invert = false,
  height = 140,
  accent = C.accent,
  dangerColor = C.danger,
  format = fmt.int,
  axis = [],
  live = false,
  gridLines = 3,
  overlay,
  overlayColor = C.warn,
}: {
  data: StreamPoint[];
  domain: [number, number];
  threshold?: { value: number; label: string };
  invert?: boolean;
  height?: number;
  accent?: string;
  dangerColor?: string;
  format?: (v: number) => string;
  axis?: string[];
  live?: boolean;
  gridLines?: number;
  /** Optional secondary series drawn as a faint line over the same domain
   *  (no area, no danger zones). Aligns 1:1 with `data` by index — used for a
   *  worst-case envelope (e.g. MSPT max above the average). */
  overlay?: StreamPoint[];
  overlayColor?: string;
}) {
  const W = 320;
  const H = 100;
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const [hover, setHover] = React.useState<number | null>(null);
  const uid = React.useId().replace(/:/g, "");

  const n = data.length;
  const [dLo, dHi] = domain;
  const span = dHi - dLo || 1;
  const xFor = (i: number) => (n <= 1 ? 0 : (i / (n - 1)) * W);
  const yFor = (v: number) =>
    H - ((Math.max(dLo, Math.min(dHi, v)) - dLo) / span) * H;

  // Only the points with readings; keep their original index for x-position.
  const pts = data
    .map((p, i) => ({ i, v: p.v }))
    .filter((p): p is { i: number; v: number } => p.v != null);

  if (pts.length < 2) {
    return (
      <div
        style={{ height }}
        className="grid place-items-center font-mono text-2xs text-text-faint"
      >
        collecting…
      </div>
    );
  }

  const linePts = pts
    .map((p) => `${xFor(p.i).toFixed(2)},${yFor(p.v).toFixed(2)}`)
    .join(" ");
  const areaPts = `${xFor(pts[0]!.i)},${H} ${linePts} ${xFor(pts[pts.length - 1]!.i)},${H}`;

  const overlayPts = (overlay ?? [])
    .map((p, i) => ({ i, v: p.v }))
    .filter((p): p is { i: number; v: number } => p.v != null);
  const overlayLine =
    overlayPts.length >= 2
      ? overlayPts
          .map((p) => `${xFor(p.i).toFixed(2)},${yFor(p.v).toFixed(2)}`)
          .join(" ")
      : null;

  const thY = threshold ? yFor(threshold.value) : null;
  const dangerRect =
    threshold && thY != null
      ? invert
        ? { y: thY, h: H - thY }
        : { y: 0, h: thY }
      : null;
  const safeRect =
    threshold && thY != null
      ? invert
        ? { y: 0, h: thY }
        : { y: thY, h: H - thY }
      : { y: 0, h: H };

  const last = pts[pts.length - 1]!.v;
  const lastInDanger =
    threshold != null &&
    (invert ? last < threshold.value : last > threshold.value);

  function onMove(e: React.MouseEvent<HTMLDivElement>) {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return;
    const fx = (e.clientX - r.left) / r.width;
    setHover(Math.max(0, Math.min(n - 1, Math.round(fx * (n - 1)))));
  }

  const hoverVal = hover != null ? data[hover]?.v ?? null : null;

  return (
    <div
      ref={wrapRef}
      className="relative w-full"
      onMouseMove={onMove}
      onMouseLeave={() => setHover(null)}
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={height}
        preserveAspectRatio="none"
        style={{ display: "block", overflow: "visible" }}
      >
        <defs>
          <clipPath id={`safe-${uid}`}>
            <rect x="0" y={safeRect.y} width={W} height={safeRect.h} />
          </clipPath>
          {dangerRect && (
            <clipPath id={`dgr-${uid}`}>
              <rect x="0" y={dangerRect.y} width={W} height={dangerRect.h} />
            </clipPath>
          )}
          <linearGradient id={`safefill-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity={invert ? 0.04 : 0.32} />
            <stop offset="100%" stopColor={accent} stopOpacity={invert ? 0.28 : 0.02} />
          </linearGradient>
          <linearGradient id={`dgrfill-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={dangerColor} stopOpacity={invert ? 0.02 : 0.32} />
            <stop offset="100%" stopColor={dangerColor} stopOpacity={invert ? 0.28 : 0.04} />
          </linearGradient>
        </defs>

        {Array.from({ length: gridLines }).map((_, k) => {
          const y = H * ((k + 1) / (gridLines + 1));
          return (
            <line
              key={k}
              x1="0"
              x2={W}
              y1={y}
              y2={y}
              stroke={C.line}
              strokeWidth="0.5"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}

        <polygon points={areaPts} fill={`url(#safefill-${uid})`} clipPath={`url(#safe-${uid})`} />
        {dangerRect && (
          <polygon points={areaPts} fill={`url(#dgrfill-${uid})`} clipPath={`url(#dgr-${uid})`} />
        )}

        <polyline
          points={linePts}
          fill="none"
          stroke={accent}
          strokeWidth="1.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          clipPath={`url(#safe-${uid})`}
        />
        {dangerRect && (
          <polyline
            points={linePts}
            fill="none"
            stroke={dangerColor}
            strokeWidth="1.7"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            clipPath={`url(#dgr-${uid})`}
          />
        )}

        {overlayLine && (
          <polyline
            points={overlayLine}
            fill="none"
            stroke={overlayColor}
            strokeOpacity="0.5"
            strokeWidth="1"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        )}

        {threshold && thY != null && (
          <line
            x1="0"
            x2={W}
            y1={thY}
            y2={thY}
            stroke={dangerColor}
            strokeOpacity="0.55"
            strokeWidth="1"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />
        )}

        {hover != null && (
          <line
            x1={xFor(hover)}
            x2={xFor(hover)}
            y1="0"
            y2={H}
            stroke={C.text}
            strokeOpacity="0.4"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>

      {live && (
        <span
          aria-hidden
          className="animate-pixel-pulse"
          style={{
            position: "absolute",
            right: 0,
            top: `${(yFor(last) / H) * 100}%`,
            width: 8,
            height: 8,
            marginTop: -4,
            marginRight: -2,
            background: lastInDanger ? dangerColor : accent,
            boxShadow: `0 0 12px ${lastInDanger ? dangerColor : accent}`,
          }}
        />
      )}

      {hover != null && hoverVal != null && (
        <div
          className="pointer-events-none absolute z-10 rounded-block border border-border-strong px-2 py-1.5 font-mono text-[10px] whitespace-nowrap shadow-(--shadow-block-sm)"
          style={{
            left: `${(xFor(hover) / W) * 100}%`,
            top: 0,
            transform: `translate(${(xFor(hover) / W) * 100 > 60 ? "-104%" : "4%"}, -2px)`,
            background: C.tooltipBg,
          }}
        >
          <div
            className="font-display text-sm"
            style={{
              color:
                threshold &&
                (invert ? hoverVal < threshold.value : hoverVal > threshold.value)
                  ? dangerColor
                  : accent,
            }}
          >
            {format(hoverVal)}
          </div>
          <div className="mt-0.5 text-text-faint">{fmt.clock(data[hover]!.t)}</div>
        </div>
      )}

      {axis.length > 0 && (
        <div className="mt-1.5 flex justify-between font-mono text-[9px] tracking-[0.04em] text-text-faint">
          {axis.map((a, i) => (
            <span key={i} style={{ color: i === axis.length - 1 ? accent : undefined }}>
              {a}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── MiniSpark — tiny inline sparkline for stat tiles ──────────────────── */
export function MiniSpark({
  data,
  accent = C.accent,
  height = 30,
  danger = false,
  dangerColor = C.danger,
}: {
  data: Array<number | null>;
  accent?: string;
  height?: number;
  danger?: boolean;
  dangerColor?: string;
}) {
  const vals = data.filter((v): v is number => v != null);
  if (vals.length < 2) return <div style={{ height }} />;
  const W = 120;
  const H = 34;
  const max = Math.max(...vals);
  const min = Math.min(...vals);
  const span = max - min || 1;
  const pts = data
    .map((v, i) =>
      v == null ? null : `${(i / (data.length - 1)) * W},${H - ((v - min) / span) * (H - 4) - 2}`,
    )
    .filter((p): p is string => p != null)
    .join(" ");
  const c = danger ? dangerColor : accent;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      height={height}
      preserveAspectRatio="none"
      style={{ display: "block", overflow: "visible" }}
    >
      <polygon points={`0,${H} ${pts} ${W},${H}`} fill={c} opacity="0.12" />
      <polyline
        points={pts}
        fill="none"
        stroke={c}
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* ── SegMeter — segmented "XP-bar" gauge ───────────────────────────────── */
export function SegMeter({
  value,
  max,
  segments = 22,
  accent = C.accent,
  dangerColor = C.danger,
  warnColor = C.warn,
  warnAt = 0.75,
  dangerAt = 0.9,
  invert = false,
  height = 12,
}: {
  value: number;
  max: number;
  segments?: number;
  accent?: string;
  dangerColor?: string;
  warnColor?: string;
  warnAt?: number;
  dangerAt?: number;
  invert?: boolean;
  height?: number;
}) {
  const frac = Math.max(0, Math.min(1, value / max));
  const lit = Math.round(frac * segments);
  const litColor = invert
    ? frac <= 0.6
      ? dangerColor
      : frac <= 0.85
        ? warnColor
        : accent
    : frac > dangerAt
      ? dangerColor
      : frac > warnAt
        ? warnColor
        : accent;
  return (
    <div className="flex w-full gap-0.5" style={{ height }}>
      {Array.from({ length: segments }).map((_, i) => {
        const on = i < lit;
        return (
          <span
            key={i}
            className="flex-1 rounded-[1px] transition-[background,box-shadow] duration-300"
            style={{
              background: on ? litColor : C.line,
              boxShadow: on
                ? `inset 0 1px 0 rgba(255,255,255,.25), 0 0 6px ${litColor}66`
                : "inset 0 1px 0 rgba(255,255,255,.03)",
            }}
          />
        );
      })}
    </div>
  );
}

/* ── StackedBar — horizontal proportion bar ────────────────────────────── */
export function StackedBar({
  parts,
  height = 14,
}: {
  parts: Array<{ label: string; pct: number; color: string }>;
  height?: number;
}) {
  return (
    <div
      className="flex w-full overflow-hidden rounded-block border border-black/35 shadow-(--shadow-bevel)"
      style={{ height }}
    >
      {parts.map((p, i) => (
        <span
          key={i}
          title={`${p.label} · ${Math.round(p.pct * 100)}%`}
          style={{
            width: `${p.pct * 100}%`,
            background: p.color,
            boxShadow: "inset 0 1px 0 rgba(255,255,255,.18), inset -1px 0 0 rgba(0,0,0,.3)",
          }}
        />
      ))}
    </div>
  );
}

/* ── RadialDial — semicircular segmented gauge (TPS hero) ───────────────── */
export function RadialDial({
  value,
  max = 20,
  accent = C.accent,
  dangerColor = C.danger,
  warnColor = C.warn,
  size = 156,
  segments = 28,
}: {
  value: number;
  max?: number;
  accent?: string;
  dangerColor?: string;
  warnColor?: string;
  size?: number;
  segments?: number;
}) {
  const frac = Math.max(0, Math.min(1, value / max));
  const lit = Math.round(frac * segments);
  const cx = size / 2;
  const cy = size / 2;
  const rOuter = size / 2 - 3;
  const rInner = size / 2 - 15;
  const litColor = frac >= 0.9 ? accent : frac >= 0.75 ? warnColor : dangerColor;
  const totalDeg = 240;
  const rad = (d: number) => (d * Math.PI) / 180;
  const p = (r: number, a: number): [number, number] => [
    cx + r * Math.cos(rad(a)),
    cy + r * Math.sin(rad(a)),
  ];
  const segs = [];
  for (let i = 0; i < segments; i++) {
    const a0 = 150 + (i / segments) * totalDeg;
    const a1 = 150 + ((i + 0.82) / segments) * totalDeg;
    const [x0, y0] = p(rOuter, a0);
    const [x1, y1] = p(rOuter, a1);
    const [x2, y2] = p(rInner, a1);
    const [x3, y3] = p(rInner, a0);
    const on = i < lit;
    segs.push(
      <path
        key={i}
        d={`M${x0},${y0} A${rOuter},${rOuter} 0 0 1 ${x1},${y1} L${x2},${y2} A${rInner},${rInner} 0 0 0 ${x3},${y3} Z`}
        fill={on ? litColor : C.line}
        style={{
          filter: on ? `drop-shadow(0 0 3px ${litColor}88)` : "none",
          transition: "fill .3s",
        }}
      />,
    );
  }
  return (
    <svg
      viewBox={`0 0 ${size} ${size * 0.74}`}
      width={size}
      height={size * 0.74}
      style={{ display: "block", overflow: "visible" }}
    >
      {segs}
    </svg>
  );
}

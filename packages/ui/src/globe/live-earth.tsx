"use client";

/**
 * LiveEarth: the pixel-blocky Earth that anchors the Atlas landing hero, the
 * map view, and the beacon-onboarding flow.
 *
 * - `globe`: canvas-rendered, ref-driven animation loop (no React re-renders
 *   for spin / drag / momentum). Drag to spin; release with momentum.
 * - `flat`: a static SVG equirectangular map reusing the same continent data.
 *
 * Published beacons are placed at real lat/lon. A pin is a pulsing halo + ring
 * + bright core; the highlighted pin gets a brighter, larger treatment.
 *
 * The onboarding flow additionally drives a single **draft beacon**: a marker
 * the host app positions and lights independently of the published set: plus
 * an imperative {@link LiveEarthHandle} for the camera-ease and ignition
 * animations. All motion is gated on `prefers-reduced-motion`.
 */

import * as React from "react";
import { RefreshCw } from "lucide-react";
import type { CommunityLocation, ServerLocation } from "@thoughts-on-things/beacon-protocol";

import { Badge } from "../badge";
import { Mono } from "../mono";
import { StatusDot } from "../status-dot";
import {
  COUNTRY_BORDER_LINES,
  COASTLINE_LINES,
  EARTH_H,
  type GeoLinePoint,
  GLOBE_PERSPECTIVE,
  hashId,
  lonLatToXY,
  projectGlobe,
} from "./earth-geometry";

const {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} = React;

/** The minimum a beacon must expose to land a pin on the earth. */
export interface GlobeBeacon {
  id: string;
  name: string;
  serverLocation: ServerLocation;
  communityLocation: CommunityLocation;
  vibe: string;
  online: number;
  cap: number;
  /** Whether the beacon's server is reachable. Undefined is treated as
   *  online so older payloads keep their pulsing pins. An offline beacon
   *  renders as a dim, non-pulsing square so explorers can still see the
   *  community on the map but read at a glance that it's dark right now. */
  isOnline?: boolean;
  /** null when the beacon hasn't published a location: pin is skipped. */
  lat: number | null;
  lon: number | null;
  /** Code of the Atlas node that last ingested this beacon's heartbeat.
   *  Drives the transmission arc on selection — when set and the matching
   *  node is in `nodes`, an arc draws from the pin to that satellite. */
  lastIngestNode?: string;
}

/**
 * One Atlas node rendered as an orbiting satellite. Identity is the `code`
 * (a derived string like `us-chicago`); the visual position is `(lat, lon)`
 * lifted to {@link ORBIT_RADIUS} times the earth's radius.
 */
export interface GlobeNode {
  code: string;
  /** Human label rendered next to the satellite (city / metro). */
  locality: string;
  lat: number;
  lon: number;
}

function locationLabel(location: CommunityLocation): string {
  return (
    [location.locality, location.subdivisionCode, location.countryCode]
      .filter(Boolean)
      .join(", ") || location.region.toUpperCase()
  );
}

/**
 * A single in-progress beacon the onboarding flow renders on the globe,
 * independent of the published {@link GlobeBeacon} set.
 */
export interface DraftBeacon {
  /** Stable key: seeds the pulse phase. */
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** 0 → just placed (dim, under construction); 1 → fully built. The marker
   *  visibly gains light as this rises. */
  construction: number;
  /** True once ignited: the marker renders in its lit steady state. */
  lit: boolean;
}

/** Imperative animation hooks the onboarding flow drives. */
export interface LiveEarthHandle {
  /** Ease the camera until `(lat, lon)` faces the viewer. Pass `durationMs`
   *  to override the default {@link CAMERA_EASE_MS} for a single ease — useful
   *  for slow guided tours that want a calmer glide. */
  cameraEaseTo: (lat: number, lon: number, durationMs?: number) => void;
  /** Play the one-shot ignition animation on the draft beacon. */
  ignite: () => void;
}

export type EarthVariant = "globe" | "flat";

/** Duration of the camera-ease glide, in ms. */
export const CAMERA_EASE_MS = 1300;
/** Duration of the ignition animation, in ms: time a host should wait
 *  before handing off after calling {@link LiveEarthHandle.ignite}. */
export const IGNITION_MS = 1900;

/** Default space backdrop: a dark radial vignette behind the earth. */
const SPACE_BACKDROP =
  "radial-gradient(ellipse at 50% 65%, #07111c 0%, #0b0a08 60%, #020406 100%)";

/**
 * Orbital radius for Atlas-node satellites, as a multiple of the earth's
 * rendered radius. Picked so satellites read as clearly suspended above
 * the surface, not as a marker stuck to the limb. The number isn't
 * physical — geostationary orbit is ~6.6× earth radii — it's the smallest
 * lift that makes the satellite obviously detached from any pin beneath it.
 */
export const ORBIT_RADIUS = 1.35;

/** Extra canvas space (as a fraction of the globe footprint) reserved on
 *  each side for orbiting satellites and their labels. Without this padding,
 *  a satellite hovering near the limb gets clipped at the canvas edge along
 *  with its caption. The globe itself is unchanged — only the surrounding
 *  canvas extends. The wrap div is absolutely positioned so this extra
 *  area doesn't push the surrounding layout. */
const CANVAS_OVERHANG = 0.22;

interface LiveEarthProps {
  beacons: GlobeBeacon[];
  /**
   * Atlas nodes to render as orbiting satellites. Empty / omitted = no
   * satellites and no transmission arcs. Globe variant only; the flat
   * variant ignores this prop.
   */
  nodes?: GlobeNode[];
  accent?: string;
  highlightId?: string;
  variant?: EarthVariant;
  height?: number;
  showHud?: boolean;
  tooltipsAlwaysOn?: boolean;
  /** An in-progress beacon rendered on top of `beacons` (globe variant). */
  draftBeacon?: DraftBeacon;
  /**
   * Backdrop behind the earth. Defaults to the space vignette; pass
   * `"transparent"` to let the earth float on its host section's own
   * background (the canvas already paints its own stars + atmosphere).
   */
  background?: string;
  /**
   * When false, the ambient auto-spin is suppressed so the globe holds wherever
   * the camera was last left: what an explorer surface wants after easing onto
   * a selected beacon. Defaults to true (the landing hero keeps spinning).
   * Globe variant only.
   */
  spin?: boolean;
  /**
   * Fired with a beacon id when its pin is clicked (globe variant). A click is
   * distinguished from a drag by pointer travel, so spinning the globe never
   * fires a selection.
   */
  onSelectBeacon?: (id: string) => void;
  /**
   * Fired with an Atlas node's `code` when its satellite is clicked. Same
   * click/drag discrimination as {@link onSelectBeacon}. If both a satellite
   * and a beacon would be hit by the same pointer, the satellite wins — it
   * sits higher in z-space and visually sits on top.
   */
  onSelectNode?: (code: string) => void;
}

/** Reflects the user's `prefers-reduced-motion` setting, live. */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return reduced;
}

export const LiveEarth = forwardRef<LiveEarthHandle, LiveEarthProps>(
  function LiveEarth(
    {
      beacons,
      nodes,
      accent = "#46c97a",
      highlightId,
      variant = "globe",
      height = 600,
      showHud = true,
      tooltipsAlwaysOn = false,
      draftBeacon,
      background = SPACE_BACKDROP,
      spin = true,
      onSelectBeacon,
      onSelectNode,
    },
    ref,
  ) {
    /* `height` is a desktop ceiling: the earth renders square and never wider
       than its container, so it stays whole on narrow screens. */
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const [size, setSize] = useState(height);
    const reducedMotion = usePrefersReducedMotion();
    useEffect(() => {
      const el = wrapRef.current;
      if (!el) return;
      const measure = () => setSize(Math.min(height, el.clientWidth));
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, [height]);

    return (
      <div
        ref={wrapRef}
        className={
          "relative flex w-full items-center justify-center " +
          // The globe variant absolutely positions its canvas with a halo of
          // padding for satellite overhang; clipping that here would defeat
          // the whole point. The flat variant always fits its box, so
          // visible overflow is safe in either case.
          "overflow-visible"
        }
        style={{ background, minHeight: size, height: size }}
      >
        {variant === "globe" ? (
          <GlobeEarth
            ref={ref}
            beacons={beacons}
            nodes={nodes}
            accent={accent}
            highlightId={highlightId}
            height={size}
            draftBeacon={draftBeacon}
            reducedMotion={reducedMotion}
            spin={spin}
            onSelectBeacon={onSelectBeacon}
            onSelectNode={onSelectNode}
          />
        ) : (
          <FlatEarth
            beacons={beacons}
            accent={accent}
            highlightId={highlightId}
            height={size}
            tooltipsAlwaysOn={tooltipsAlwaysOn}
            reducedMotion={reducedMotion}
          />
        )}
        {showHud ? (
          <EarthHud
            accent={accent}
            beacons={beacons}
            highlightId={highlightId}
            variant={variant}
          />
        ) : null}
      </div>
    );
  },
);

/* ── GlobeEarth (canvas, animated) ──────────────────────────── */

const INITIAL_LON = -90; // center on the Americas
const INITIAL_PITCH = 12; // tip the northern hemisphere toward the viewer
const PITCH_LIMIT = 80; // clamp drag pitch so the globe can't flip
const AMBIENT_VLON = -0.02; // slow leftward spin (deg per ~16ms)

interface GlobeState {
  lon: number;
  pitch: number;
  vLon: number;
  vPitch: number;
  dragging: boolean;
  lastPointerX: number;
  lastPointerY: number;
  time: number;
  hoverBeacon: string | null;
  hoverNode: string | null;
  lastFrame: number;
  /** False while the globe is scrolled out of view: the loop idles. */
  visible: boolean;
  /** performance.now() when a camera-ease began; 0 = inactive. */
  easeStart: number;
  easeFromLon: number;
  easeToLon: number;
  easeFromPitch: number;
  easeToPitch: number;
  easeDuration: number;
  /** performance.now() when ignition began; 0 = not igniting. */
  igniteStart: number;
}

interface Projected {
  x: number;
  y: number;
  z: number;
  scale: number;
}

interface Star {
  x: number;
  y: number;
  size: number;
  base: number;
  tw: number;
}

// The sphere projection is shared with the static OG globe so both frame the
// earth identically; see `projectGlobe` in earth-geometry.
const project = projectGlobe;

function strokeGeoLines(
  ctx: CanvasRenderingContext2D,
  lines: GeoLinePoint[][],
  lonOff: number,
  pitch: number,
  cx: number,
  cy: number,
  r: number,
  style: string,
  width: number,
  minZ: number,
): void {
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (const line of lines) {
    let started = false;
    let prevX = 0;
    let prevY = 0;
    for (const point of line) {
      const p = project(point.lat, point.lon, lonOff, pitch, cx, cy, r);
      const jump = started && Math.hypot(p.x - prevX, p.y - prevY) > r * 0.34;
      if (p.z < minZ || jump) {
        started = false;
        prevX = p.x;
        prevY = p.y;
        continue;
      }
      if (!started) {
        ctx.moveTo(p.x, p.y);
        started = true;
      } else {
        ctx.lineTo(p.x, p.y);
      }
      prevX = p.x;
      prevY = p.y;
    }
  }
  ctx.stroke();
}

/* ── small numeric helpers ──────────────────────────────────── */

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Cubic ease: slow in, slow out. */
function easeInOutCubic(k: number): number {
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

/** Quadratic ease-out: fast in, settle out. */
const easeOutQuad = (k: number): number => 1 - (1 - k) * (1 - k);

/** The equivalent of `to` nearest to `from` on the 360° circle. */
function nearestAngle(from: number, to: number): number {
  let t = to;
  while (t - from > 180) t -= 360;
  while (t - from < -180) t += 360;
  return t;
}

type RGB = readonly [number, number, number];

interface SunPosition {
  lat: number;
  lon: number;
}

interface GeoPoint {
  lat: number;
  lon: number;
  z: number;
}

/** Parse `#rrggbb` (or `#rgb`) to an RGB triple; falls back to Beacon green. */
function hexToRgb(hex: string): RGB {
  let h = hex.replace("#", "");
  if (h.length === 3) {
    h = h
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const n = Number.parseInt(h, 16);
  if (!Number.isFinite(n) || h.length !== 6) return [70, 201, 122];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function lerpRgb(a: RGB, b: RGB, t: number): RGB {
  return [
    Math.round(lerp(a[0], b[0], t)),
    Math.round(lerp(a[1], b[1], t)),
    Math.round(lerp(a[2], b[2], t)),
  ];
}

function dayOfYearUtc(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  return Math.floor((date.getTime() - start) / 86_400_000);
}

function sunPosition(date: Date): SunPosition {
  const day = dayOfYearUtc(date);
  const minutes =
    date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const declination =
    23.44 * Math.sin(((360 / 365) * (day - 81) * Math.PI) / 180);
  return {
    lat: declination,
    lon: 180 - (minutes / 4),
  };
}

function sunlightAt(lat: number, lon: number, sun: SunPosition): number {
  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180;
  const sunLat = (sun.lat * Math.PI) / 180;
  const sunLon = (sun.lon * Math.PI) / 180;
  const dot =
    Math.sin(latRad) * Math.sin(sunLat) +
    Math.cos(latRad) * Math.cos(sunLat) * Math.cos(lonRad - sunLon);
  return clamp01((dot + 0.06) / 0.42);
}

function unproject(
  x: number,
  y: number,
  lonOff: number,
  pitch: number,
  cx: number,
  cy: number,
  r: number,
): GeoPoint | null {
  const sx = (x - cx) / r;
  const sy = (y - cy) / r;
  const q = sx * sx + sy * sy;
  if (q > 1.08) return null;

  const perspectiveBase = (GLOBE_PERSPECTIVE + 1) / GLOBE_PERSPECTIVE;
  const a = 1 + q / (GLOBE_PERSPECTIVE * GLOBE_PERSPECTIVE);
  const b = (-2 * q * perspectiveBase) / GLOBE_PERSPECTIVE;
  const c = q * perspectiveBase * perspectiveBase - 1;
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return null;

  const z1 = (-b + Math.sqrt(discriminant)) / (2 * a);
  if (z1 < 0) return null;

  const invPersp = perspectiveBase - z1 / GLOBE_PERSPECTIVE;
  const sphereX = sx * invPersp;
  const y1 = sy * invPersp;

  const p = (pitch * Math.PI) / 180;
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const sphereY = y1 * cp - z1 * sp;
  const sphereZ = y1 * sp + z1 * cp;

  const lat =
    (Math.asin(Math.max(-1, Math.min(1, -sphereY))) * 180) / Math.PI;
  const lon =
    lonOff + (Math.atan2(sphereX, sphereZ) * 180) / Math.PI;
  return {
    lat,
    lon: ((((lon + 180) % 360) + 360) % 360) - 180,
    z: z1,
  };
}

/**
 * Per-globe cache for the night-side shading. Regenerating the overlay is the
 * single most expensive draw step (an unproject + sun-angle evaluation for
 * every covered pixel), but its inputs move slowly: the camera quantized to a
 * quarter degree and the sun to the minute. So each instance keeps the last
 * rendered overlay and re-blits it until an input crosses a quantum —
 * regeneration drops from every frame (60Hz) to ~5Hz during the ambient spin
 * and ~once a minute on a held camera. Per-instance (not module-level) so two
 * globes of different sizes on one page don't thrash a shared canvas.
 */
interface NightOverlayCache {
  canvas: HTMLCanvasElement;
  image: ImageData | null;
  key: string;
}

const quant = (v: number, step: number): number => Math.round(v / step) * step;

function drawNightOverlay(
  ctx: CanvasRenderingContext2D,
  cache: NightOverlayCache,
  sun: SunPosition,
  lonOff: number,
  pitch: number,
  cx: number,
  cy: number,
  r: number,
): void {
  const sample = 2;
  const d = Math.ceil((r * 2) / sample);
  if (d <= 0) return;

  // Quantized inputs: a quarter degree of camera is sub-pixel at the soft,
  // smoothed terminator; the sun moves ~0.004°/s so a minute bucket is exact
  // for all practical purposes.
  const lonQ = quant(lonOff, 0.25);
  const pitchQ = quant(pitch, 0.25);
  const sunLatQ = quant(sun.lat, 0.1);
  const sunLonQ = quant(sun.lon, 0.1);
  const key = `${d}|${lonQ}|${pitchQ}|${sunLatQ}|${sunLonQ}`;

  if (cache.key !== key) {
    if (cache.canvas.width !== d || cache.canvas.height !== d) {
      cache.canvas.width = d;
      cache.canvas.height = d;
      cache.image = null;
    }
    const overlayCtx = cache.canvas.getContext("2d");
    if (!overlayCtx) return;
    if (!cache.image) cache.image = overlayCtx.createImageData(d, d);
    const data = cache.image.data;
    data.fill(0); // the reused buffer still holds the previous frame's night
    for (let py = 0; py < d; py++) {
      const y = cy - r + py * sample;
      for (let px = 0; px < d; px++) {
        const x = cx - r + px * sample;
        const geo = unproject(x, y, lonQ, pitchQ, cx, cy, r);
        if (!geo) continue;
        const night = Math.pow(1 - sunlightAt(geo.lat, geo.lon, sun), 1.28);
        if (night < 0.02) continue;
        const alpha = Math.round(night * (82 + geo.z * 38));
        const i = (py * d + px) * 4;
        data[i] = 0;
        data[i + 1] = 5;
        data[i + 2] = 14;
        data[i + 3] = alpha;
      }
    }
    overlayCtx.putImageData(cache.image, 0, 0);
    cache.key = key;
  }

  const smoothing = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(cache.canvas, cx - r, cy - r, r * 2, r * 2);
  ctx.imageSmoothingEnabled = smoothing;

  const rim = ctx.createRadialGradient(cx, cy, r * 0.88, cx, cy, r * 1.006);
  rim.addColorStop(0, "rgba(70,132,166,0)");
  rim.addColorStop(0.86, "rgba(65,130,170,0.075)");
  rim.addColorStop(1, "rgba(65,130,170,0)");
  ctx.fillStyle = rim;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
}

/** Sun position, bucketed to the minute — it moves ~0.25°/min, far below
 *  anything the overlay quantization can resolve, and computing it per frame
 *  allocates a Date 60 times a second for an identical answer. */
let sunCache: { bucket: number; sun: SunPosition } | null = null;
function cachedSunPosition(): SunPosition {
  const bucket = Math.floor(Date.now() / 60_000);
  if (!sunCache || sunCache.bucket !== bucket) {
    sunCache = { bucket, sun: sunPosition(new Date()) };
  }
  return sunCache.sun;
}

/**
 * Pre-rendered pin-glow sprite, one per accent color. The glow gradient is
 * identical for every live pin; building a fresh CanvasGradient per pin per
 * frame (hundreds a second on a busy globe) is pure GC churn. A blit of this
 * sprite scaled to the pin's glow radius draws the exact same pixels.
 */
const GLOW_SPRITE_R = 32;
const glowSprites = new Map<string, HTMLCanvasElement>();
function glowSprite(accent: string): HTMLCanvasElement {
  let sprite = glowSprites.get(accent);
  if (!sprite) {
    sprite = document.createElement("canvas");
    sprite.width = sprite.height = GLOW_SPRITE_R * 2;
    const sctx = sprite.getContext("2d");
    if (sctx) {
      const g = sctx.createRadialGradient(
        GLOW_SPRITE_R,
        GLOW_SPRITE_R,
        0,
        GLOW_SPRITE_R,
        GLOW_SPRITE_R,
        GLOW_SPRITE_R,
      );
      g.addColorStop(0, `${accent}cc`);
      g.addColorStop(0.45, `${accent}55`);
      g.addColorStop(1, `${accent}00`);
      sctx.fillStyle = g;
      sctx.fillRect(0, 0, GLOW_SPRITE_R * 2, GLOW_SPRITE_R * 2);
    }
    glowSprites.set(accent, sprite);
  }
  return sprite;
}

const rgba = (c: RGB, a: number): string =>
  `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;

/** A draft beacon under construction reads cool and grey until it has light. */
const DRAFT_GREY: RGB = [99, 116, 138];

interface GlobeEarthProps {
  beacons: GlobeBeacon[];
  nodes?: GlobeNode[];
  accent: string;
  highlightId?: string;
  height: number;
  draftBeacon?: DraftBeacon;
  reducedMotion: boolean;
  spin: boolean;
  onSelectBeacon?: (id: string) => void;
  onSelectNode?: (code: string) => void;
}

const GlobeEarth = forwardRef<LiveEarthHandle, GlobeEarthProps>(
  function GlobeEarth(
    {
      beacons,
      nodes,
      accent,
      highlightId,
      height,
      draftBeacon,
      reducedMotion,
      spin,
      onSelectBeacon,
      onSelectNode,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const stateRef = useRef<GlobeState>({
      lon: INITIAL_LON,
      pitch: INITIAL_PITCH,
      vLon: AMBIENT_VLON,
      vPitch: 0,
      dragging: false,
      lastPointerX: 0,
      lastPointerY: 0,
      time: 0,
      hoverBeacon: null,
      hoverNode: null,
      lastFrame: 0,
      visible: true,
      easeStart: 0,
      easeFromLon: 0,
      easeToLon: 0,
      easeFromPitch: 0,
      easeToPitch: 0,
      easeDuration: CAMERA_EASE_MS,
      igniteStart: 0,
    });
    const [hoverBeacon, setHoverBeacon] = useState<string | null>(null);
    const [hoverNode, setHoverNode] = useState<string | null>(null);

    /* Live props the render loop reads through refs: so the loop is set up
       once (on mount / resize) instead of being torn down and rebuilt every
       time a prop changes. */
    const accentRef = useRef(accent);
    const beaconsRef = useRef(beacons);
    const nodesRef = useRef(nodes);
    const highlightRef = useRef(highlightId);
    const draftRef = useRef(draftBeacon);
    const reducedRef = useRef(reducedMotion);
    const spinRef = useRef(spin);
    const onSelectRef = useRef(onSelectBeacon);
    const onSelectNodeRef = useRef(onSelectNode);
    useEffect(() => {
      accentRef.current = accent;
      beaconsRef.current = beacons;
      nodesRef.current = nodes;
      highlightRef.current = highlightId;
      draftRef.current = draftBeacon;
      reducedRef.current = reducedMotion;
      spinRef.current = spin;
      onSelectRef.current = onSelectBeacon;
      onSelectNodeRef.current = onSelectNode;
    });

    /* Pointer-down position: the click/drag discriminator in `onUp`. */
    const downRef = useRef({ x: 0, y: 0 });

    /* Imperative handle: the onboarding flow eases the camera onto the draft
       and ignites it. Both mutate the loop's state ref; no React re-render. */
    useImperativeHandle(
      ref,
      () => ({
        cameraEaseTo(lat: number, lon: number, durationMs?: number) {
          const st = stateRef.current;
          const toPitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, lat));
          if (reducedRef.current) {
            st.lon = ((lon % 360) + 360) % 360;
            st.pitch = toPitch;
            st.vLon = 0;
            st.vPitch = 0;
            st.easeStart = 0;
            return;
          }
          st.easeFromLon = st.lon;
          st.easeFromPitch = st.pitch;
          st.easeToLon = nearestAngle(st.lon, lon);
          st.easeToPitch = toPitch;
          st.easeDuration =
            durationMs && durationMs > 0 ? durationMs : CAMERA_EASE_MS;
          st.easeStart = performance.now();
        },
        ignite() {
          stateRef.current.igniteStart = performance.now();
        },
      }),
      [],
    );

    /* Stable, seeded starfield. */
    const stars = useMemo<Star[]>(() => {
      let s = 9301;
      const rand = () => {
        s = (s * 9301 + 49297) % 233280;
        return s / 233280;
      };
      return Array.from({ length: 160 }, () => ({
        x: rand(),
        y: rand(),
        size: rand() < 0.1 ? 1.8 : rand() < 0.35 ? 1.0 : 0.5,
        base: 0.18 + rand() * 0.55,
        tw: rand() * Math.PI * 2,
      }));
    }, []);

    /* Per-beacon pulse phase, cached by id so pins don't all pulse in sync. */
    const phaseFor = useMemo(() => {
      const cache = new Map<string, number>();
      return (id: string) => {
        let v = cache.get(id);
        if (v === undefined) {
          v = hashId(id);
          cache.set(id, v);
        }
        return v;
      };
    }, []);

    /* Render loop. Highlight changes never move the globe: it spins at its
       own calm pace and the HUD/chip names whoever is highlighted. */
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      // The wrap's ResizeObserver can transiently report a 0 width before
      // first layout; skip setup until we have real pixels to draw into,
      // otherwise the night-overlay createImageData call blows up.
      if (height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      // Canvas is square but larger than the globe footprint so satellites
      // and their labels can render past the limb without clipping. The
      // wrap div is absolutely positioned and centered on its parent, so
      // this extra area doesn't push the surrounding layout around.
      const pad = Math.round(height * CANVAS_OVERHANG);
      const W = height + 2 * pad;
      const H = W;
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);

      const cx = W / 2;
      const cy = H * 0.5;
      // Keep the sphere large; the atmosphere is now a tight rim, not a halo.
      // r stays anchored to the original `height` so adding overhang doesn't
      // resize the visible globe — only the surrounding empty space grows.
      const r = height * 0.493;
      const PULSE_DUR = 2400;

      const nightCache: NightOverlayCache = {
        canvas: document.createElement("canvas"),
        image: null,
        key: "",
      };

      let raf = 0;
      let running = false;
      const draw = (t: number) => {
        const st = stateRef.current;
        // Clamp the frame delta: a long gap (tab blur, GC pause) must not
        // lurch the globe forward: it eases on instead.
        const dt = Math.min(50, st.lastFrame ? t - st.lastFrame : 16);
        st.lastFrame = t;
        st.time = t;

        // Fully park the loop while scrolled off-screen — the
        // IntersectionObserver below restarts it the moment the globe is
        // back in view.
        if (!st.visible) {
          running = false;
          return;
        }

        const accent = accentRef.current;
        const beacons = beaconsRef.current;
        const nodes = nodesRef.current;
        const highlightId = highlightRef.current;
        const draft = draftRef.current;
        const reduced = reducedRef.current;
        const spin = spinRef.current;
        const accentRgb = hexToRgb(accent);
        const sun = cachedSunPosition();

        /* Camera. A camera-ease overrides everything; otherwise the globe
           drifts on its ambient spin (suppressed while a draft beacon is
           being built, or under reduced motion) and yields to drag. */
        if (st.easeStart) {
          const k = Math.min(1, (t - st.easeStart) / st.easeDuration);
          const e = easeInOutCubic(k);
          st.lon = st.easeFromLon + (st.easeToLon - st.easeFromLon) * e;
          st.pitch = st.easeFromPitch + (st.easeToPitch - st.easeFromPitch) * e;
          st.vLon = 0;
          st.vPitch = 0;
          if (k >= 1) {
            st.easeStart = 0;
            st.lon = ((st.lon % 360) + 360) % 360;
          }
        } else {
          const ambient = reduced || draft || !spin ? 0 : AMBIENT_VLON;
          if (!st.dragging) {
            st.vLon = st.vLon * 0.93 + ambient * 0.07;
            st.vPitch = st.vPitch * 0.86;
          }
          st.lon = (st.lon + st.vLon * (dt / 16) + 360) % 360;
          st.pitch = Math.max(
            -PITCH_LIMIT,
            Math.min(PITCH_LIMIT, st.pitch + st.vPitch * (dt / 16)),
          );
        }

        ctx.clearRect(0, 0, W, H);

        /* Stars */
        for (const s of stars) {
          const a = reduced
            ? s.base
            : Math.min(1, s.base + Math.sin(t * 0.0014 + s.tw) * 0.18);
          ctx.fillStyle = `rgba(229,239,250,${a.toFixed(3)})`;
          ctx.fillRect(s.x * W, s.y * H, s.size, s.size);
        }

        /* Soft atmosphere: a tight accent rim hugging the disk. */
        const atmoGrad = ctx.createRadialGradient(
          cx,
          cy,
          r * 0.998,
          cx,
          cy,
          r * 1.006,
        );
        atmoGrad.addColorStop(0, `${accent}08`);
        atmoGrad.addColorStop(1, `${accent}00`);
        ctx.fillStyle = atmoGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.006, 0, Math.PI * 2);
        ctx.fill();

        /* Ocean disk */
        const ocean = ctx.createRadialGradient(
          cx - r * 0.35,
          cy - r * 0.4,
          r * 0.05,
          cx,
          cy,
          r,
        );
        ocean.addColorStop(0, "#24415a");
        ocean.addColorStop(0.48, "#132a3c");
        ocean.addColorStop(0.78, "#0b1826");
        ocean.addColorStop(1, "#060b13");
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.clip();
        ctx.fillStyle = ocean;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

        const lonOff = st.lon;
        const pitch = st.pitch;

        /* Latitude / longitude meridians */
        ctx.strokeStyle = "rgba(120,160,200,0.065)";
        ctx.lineWidth = 0.8;
        for (let lat = -60; lat <= 60; lat += 30) {
          ctx.beginPath();
          let started = false;
          for (let lon = -180; lon <= 180; lon += 4) {
            const p = project(lat, lon, lonOff, pitch, cx, cy, r);
            if (p.z < 0) {
              started = false;
              continue;
            }
            if (!started) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
          }
          ctx.stroke();
        }
        for (let lon = -150; lon < 180; lon += 30) {
          ctx.beginPath();
          let started = false;
          for (let lat = -85; lat <= 85; lat += 4) {
            const p = project(lat, lon, lonOff, pitch, cx, cy, r);
            if (p.z < 0) {
              started = false;
              continue;
            }
            if (!started) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
          }
          ctx.stroke();
        }

        /* Clean linework: coastlines anchor the landmass silhouette; country
           borders add the community/place read without overwhelming the grid.
           No terrain fill — the only squares on the globe are beacons. */
        strokeGeoLines(
          ctx,
          COASTLINE_LINES,
          lonOff,
          pitch,
          cx,
          cy,
          r,
          "rgba(195,224,220,0.42)",
          1.0,
          0.08,
        );
        strokeGeoLines(
          ctx,
          COUNTRY_BORDER_LINES,
          lonOff,
          pitch,
          cx,
          cy,
          r,
          "rgba(195,224,220,0.18)",
          0.55,
          0.14,
        );

        const sunPoint = project(sun.lat, sun.lon, lonOff, pitch, cx, cy, r);
        if (sunPoint.z > 0) {
          const spec = ctx.createRadialGradient(
            sunPoint.x,
            sunPoint.y,
            0,
            sunPoint.x,
            sunPoint.y,
            r * 0.72,
          );
          spec.addColorStop(
            0,
            `rgba(205,228,240,${(0.16 * sunPoint.z).toFixed(3)})`,
          );
          spec.addColorStop(0.7, "rgba(205,228,240,0)");
          ctx.fillStyle = spec;
          ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
        }
        drawNightOverlay(ctx, nightCache, sun, lonOff, pitch, cx, cy, r);
        ctx.restore();

        /* Beacons: two staggered rings on a 2.4s cycle + a bright core,
           culled to the visible hemisphere. */
        const visiblePins: {
          b: GlobeBeacon;
          p: Projected;
          isHi: boolean;
          isHover: boolean;
        }[] = [];
        for (const b of beacons) {
          if (b.lat == null || b.lon == null) continue;
          const p = project(b.lat, b.lon, lonOff, pitch, cx, cy, r);
          if (p.z < 0.08) continue;
          visiblePins.push({
            b,
            p,
            isHi: b.id === highlightId,
            isHover: b.id === st.hoverBeacon,
          });
        }
        visiblePins.sort((a, b) => a.p.z - b.p.z);

        for (const { b, p, isHi, isHover } of visiblePins) {
          const isLive = b.isOnline !== false;
          const baseSize = isLive ? 2.8 + Math.min(6, b.online * 0.1) : 3.2;
          const sz =
            baseSize *
            (isHi ? 1.55 : isHover ? 1.25 : 1) *
            (0.85 + p.z * 0.25);

          /* Offline beacons read as a dim, steady dark-green square — present
             but not lit, so the eye picks out live communities first while
             dark ones still hint that something runs here. */
          if (!isLive) {
            const dimRgb = lerpRgb(accentRgb, [10, 16, 22], 0.7);
            ctx.fillStyle = rgba(dimRgb, 0.85);
            ctx.fillRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
            ctx.strokeStyle = rgba(accentRgb, isHi ? 0.85 : isHover ? 0.55 : 0.32);
            ctx.lineWidth = isHi ? 1.4 : 1;
            ctx.strokeRect(
              p.x - sz / 2 - 0.5,
              p.y - sz / 2 - 0.5,
              sz + 1,
              sz + 1,
            );
            continue;
          }

          const phase = phaseFor(b.id) % PULSE_DUR;
          for (let ring = 0; ring < 2; ring++) {
            const t01 = reduced
              ? 0
              : ((t + phase + ring * (PULSE_DUR / 2)) % PULSE_DUR) / PULSE_DUR;
            if (reduced && ring > 0) continue;
            const ringR = sz * (1.0 + t01 * 3.4);
            const alpha = (1 - t01) * (isHi ? 0.6 : 0.32) * (reduced ? 0.5 : 1);
            if (alpha <= 0.01) continue;
            ctx.strokeStyle =
              accent + Math.round(alpha * 255).toString(16).padStart(2, "0");
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
            ctx.stroke();
          }

          const glowR = sz * 2.2;
          ctx.drawImage(
            glowSprite(accent),
            p.x - glowR,
            p.y - glowR,
            glowR * 2,
            glowR * 2,
          );

          ctx.fillStyle = isHi ? "#ffffff" : accent;
          ctx.fillRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
          if (isHi) {
            ctx.strokeStyle = accent;
            ctx.lineWidth = 1.4;
            ctx.strokeRect(
              p.x - sz / 2 - 0.7,
              p.y - sz / 2 - 0.7,
              sz + 1.4,
              sz + 1.4,
            );
          }
        }

        /* Transmission arc: when a beacon is selected, draw a packet trail
           from its pin up to whichever Atlas node ingested its last heartbeat
           (if known), or — as a graceful fallback for older snapshots that
           predate node tracking, or a freshly-claimed beacon mid-flight — to
           the geographically nearest active node. That guarantees the arc
           always renders as long as there's a selection and at least one
           live node, instead of going silently dark when the snapshot's
           `ingestNode` happens to be unset.
           The arc renders BELOW the satellites so a satellite body sits on
           top of its own incoming packets — the visual order matches "the
           data arrives here." */
        if (nodes && nodes.length > 0 && highlightId) {
          const selected = beacons.find((b) => b.id === highlightId);
          if (selected && selected.lat != null && selected.lon != null) {
            const target = pickTransmissionTarget(
              {
                lat: selected.lat,
                lon: selected.lon,
                lastIngestNode: selected.lastIngestNode,
              },
              nodes,
            );
            if (target) {
              drawTransmissionArc(ctx, {
                fromLat: selected.lat,
                fromLon: selected.lon,
                toLat: target.lat,
                toLon: target.lon,
                lonOff,
                pitch,
                cx,
                cy,
                r,
                accentRgb,
                t,
                reduced,
              });
            }
          }
        }

        /* Atlas-node satellites: drawn after the pins so a front-side
           satellite layers cleanly over the surface. Back-side satellites
           (behind the earth disk) are culled. */
        if (nodes && nodes.length > 0) {
          drawSatellites(ctx, {
            nodes,
            lonOff,
            pitch,
            cx,
            cy,
            r,
            accentRgb,
            t,
            reduced,
          });
        }

        /* Draft beacon: the onboarding protagonist, always drawn on top. */
        if (draft) {
          const p = project(draft.lat, draft.lon, lonOff, pitch, cx, cy, r);
          if (p.z >= 0.02) {
            drawDraftBeacon(ctx, {
              p,
              cx,
              cy,
              draft,
              accentRgb,
              t,
              phase: phaseFor(draft.id) % PULSE_DUR,
              igniteStart: st.igniteStart,
              reduced,
            });
          }
        }

        raf = requestAnimationFrame(draw);
      };
      const start = () => {
        if (running) return;
        running = true;
        // Reset the delta clock so the first frame back doesn't see the
        // whole off-screen gap as elapsed time.
        stateRef.current.lastFrame = 0;
        raf = requestAnimationFrame(draw);
      };
      start();

      // Park the loop entirely while the globe is off-screen; restart on
      // re-entry.
      const io = new IntersectionObserver(
        (entries) => {
          const visible = entries[0]?.isIntersecting ?? true;
          stateRef.current.visible = visible;
          if (visible) start();
        },
        { threshold: 0 },
      );
      io.observe(canvas);

      return () => {
        running = false;
        cancelAnimationFrame(raf);
        io.disconnect();
      };
    }, [height, stars, phaseFor]);

    /* Pointer handlers */
    const onDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
      const st = stateRef.current;
      st.dragging = true;
      st.easeStart = 0; // a drag takes the camera over from any ease
      st.lastPointerX = e.clientX;
      st.lastPointerY = e.clientY;
      downRef.current = { x: e.clientX, y: e.clientY };
      st.vLon = 0;
      st.vPitch = 0;
      e.currentTarget.setPointerCapture(e.pointerId);
    }, []);

    /* Hit-test helpers shared by hover (onMove) and click (onUp). Both
       reproject from the live camera state so the cursor always lands on
       what's currently rendered, not on stale prop coordinates. Satellites
       are tested first because they visually sit above the surface; if a
       satellite and a beacon would both qualify, the satellite wins. */

    const pickNode = useCallback(
      (mx: number, my: number, hitPx: number): string | null => {
        const list = nodesRef.current;
        if (!list || list.length === 0) return null;
        const st = stateRef.current;
        const pad = Math.round(height * CANVAS_OVERHANG);
        const W = height + 2 * pad;
        const cx = W / 2;
        const cy = W / 2;
        const r = height * 0.485;
        let best: string | null = null;
        let bestD = hitPx * hitPx;
        for (const n of list) {
          const p = project(n.lat, n.lon, st.lon, st.pitch, cx, cy, r * ORBIT_RADIUS);
          // Same occlusion rule as the draw loop.
          const insideDisk = Math.hypot(p.x - cx, p.y - cy) < r;
          if (p.z < 0 && insideDisk) continue;
          const dx = p.x - mx;
          const dy = p.y - my;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            best = n.code;
          }
        }
        return best;
      },
      [height],
    );

    const pickBeacon = useCallback(
      (mx: number, my: number, hitPx: number): string | null => {
        const st = stateRef.current;
        const pad = Math.round(height * CANVAS_OVERHANG);
        const W = height + 2 * pad;
        const cx = W / 2;
        const cy = W / 2;
        const r = height * 0.485;
        let best: string | null = null;
        let bestD = hitPx * hitPx;
        for (const b of beacons) {
          if (b.lat == null || b.lon == null) continue;
          const p = project(b.lat, b.lon, st.lon, st.pitch, cx, cy, r);
          if (p.z < 0.05) continue;
          const dx = p.x - mx;
          const dy = p.y - my;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            best = b.id;
          }
        }
        return best;
      },
      [beacons, height],
    );

    const onMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const st = stateRef.current;
        if (!st.dragging) {
          /* Hover hit test: try satellites first (they sit higher in z and
             have a bigger pickable area), fall back to pins. */
          const rect = e.currentTarget.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          // Satellite hit radius: ~3× the beacon radius — the rendered body
          // + panels is wider, and a slightly generous target keeps mouse
          // selection forgiving for an element that's never the densest
          // thing on screen.
          const node = pickNode(mx, my, 22);
          const beacon = node ? null : pickBeacon(mx, my, 12);
          if (node !== st.hoverNode) {
            st.hoverNode = node;
            setHoverNode(node);
          }
          if (beacon !== st.hoverBeacon) {
            st.hoverBeacon = beacon;
            setHoverBeacon(beacon);
          }
          return;
        }
        const dx = e.clientX - st.lastPointerX;
        const dy = e.clientY - st.lastPointerY;
        st.lastPointerX = e.clientX;
        st.lastPointerY = e.clientY;
        st.lon = (st.lon + dx * 0.35 + 360) % 360;
        st.pitch = Math.max(
          -PITCH_LIMIT,
          Math.min(PITCH_LIMIT, st.pitch + dy * 0.3),
        );
        st.vLon = dx * 0.35;
        st.vPitch = dy * 0.3;
      },
      [pickBeacon, pickNode],
    );

    const onUp = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const st = stateRef.current;
        st.dragging = false;
        e.currentTarget.releasePointerCapture(e.pointerId);

        /* A near-stationary press is a click. Try the node first; if no node
           was hit, try the beacon. A real drag (the globe was spun) travels
           far enough to be ignored. */
        const onSelectBeacon = onSelectRef.current;
        const onSelectNode = onSelectNodeRef.current;
        if (!onSelectBeacon && !onSelectNode) return;
        const travel = Math.hypot(
          e.clientX - downRef.current.x,
          e.clientY - downRef.current.y,
        );
        if (travel > 5) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        if (onSelectNode) {
          const code = pickNode(mx, my, 24);
          if (code) {
            onSelectNode(code);
            return;
          }
        }
        if (onSelectBeacon) {
          const id = pickBeacon(mx, my, 14);
          if (id) onSelectBeacon(id);
        }
      },
      [pickBeacon, pickNode],
    );

    const hoverPin = hoverBeacon
      ? beacons.find((b) => b.id === hoverBeacon)
      : null;
    const hoverSat = hoverNode
      ? (nodes ?? []).find((n) => n.code === hoverNode)
      : null;
    const showPointer =
      (onSelectBeacon && hoverBeacon) || (onSelectNode && hoverNode);

    const pad = Math.round(height * CANVAS_OVERHANG);
    const paddedSize = height + 2 * pad;

    return (
      <div
        className={
          "absolute touch-none left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 " +
          (showPointer ? "cursor-pointer" : "cursor-grab active:cursor-grabbing")
        }
        style={{ width: paddedSize, height: paddedSize }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={() => {
          stateRef.current.hoverBeacon = null;
          stateRef.current.hoverNode = null;
          setHoverBeacon(null);
          setHoverNode(null);
        }}
      >
        <canvas ref={canvasRef} className="block [image-rendering:pixelated]" />
        {hoverPin ? (
          <GlobeTooltip beacon={hoverPin} accent={accent} />
        ) : hoverSat ? (
          <NodeTooltip node={hoverSat} accent={accent} />
        ) : null}
      </div>
    );
  },
);

/* ── Draft-beacon rendering ─────────────────────────────────── */

interface DraftDrawArgs {
  p: Projected;
  cx: number;
  cy: number;
  draft: DraftBeacon;
  accentRgb: RGB;
  t: number;
  phase: number;
  igniteStart: number;
  reduced: boolean;
}

/**
 * Draw the draft beacon. Three states blend into one routine:
 *
 *  - **under construction**: a cool, dim scaffold marker that gains light,
 *    glow, and a filled core as `construction` rises 0 → 1;
 *  - **igniting**: a one-shot charge → flash → beam timeline;
 *  - **lit**: the steady celebratory state. Bright core, accent rings, and a
 *    Minecraft-style beam shooting radially off the globe.
 */
function drawDraftBeacon(ctx: CanvasRenderingContext2D, a: DraftDrawArgs): void {
  const { p, cx, cy, draft, accentRgb, t, phase, igniteStart, reduced } = a;
  const c = clamp01(draft.construction);

  // Ignition clock. Reduced motion collapses the timeline to its lit endpoint.
  const ignT = igniteStart ? t - igniteStart : -1;
  const igniting = ignT >= 0 && ignT < IGNITION_MS && !reduced;
  const lit =
    draft.lit || (igniteStart > 0 && (reduced || ignT >= IGNITION_MS));

  // Radial "up" off the globe surface: the beam and lift direction.
  const dx = p.x - cx;
  const dy = p.y - cy;
  const len = Math.hypot(dx, dy) || 1;
  const nx = dx / len;
  const ny = dy / len;

  const coreSize = (5 + c * 3.5) * (0.85 + p.z * 0.3);

  if (igniting) {
    drawIgnition(ctx, { p, nx, ny, accentRgb, ignT, coreSize });
    return;
  }

  if (lit) {
    drawLitBeacon(ctx, { p, nx, ny, accentRgb, t, phase, coreSize, reduced });
    return;
  }

  /* ── Under construction ── */
  const tone = lerpRgb(DRAFT_GREY, accentRgb, 0.15 + c * 0.7);
  const pulse = reduced ? 0.5 : 0.5 + 0.5 * Math.sin((t + phase) * 0.004);

  // Glow grows with construction so the marker visibly warms up.
  const glowR = coreSize * (1.6 + c * 2.2);
  const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowR);
  glow.addColorStop(0, rgba(tone, 0.22 + c * 0.4));
  glow.addColorStop(0.5, rgba(tone, (0.1 + c * 0.18) * pulse));
  glow.addColorStop(1, rgba(tone, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2);
  ctx.fill();

  // One slow construction ring: a quiet "alive but unlit" heartbeat.
  if (!reduced) {
    const ringT = ((t + phase) % 2600) / 2600;
    const ringR = coreSize * (1 + ringT * 3);
    ctx.strokeStyle = rgba(tone, (1 - ringT) * (0.18 + c * 0.3));
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Scaffold core: a hollow square that fills in as the listing is built.
  const half = coreSize / 2;
  ctx.fillStyle = rgba(tone, 0.25 + c * 0.7);
  ctx.fillRect(p.x - half * c, p.y - half * c, coreSize * c, coreSize * c);
  ctx.strokeStyle = rgba(tone, 0.7 + c * 0.3);
  ctx.lineWidth = 1.4;
  ctx.strokeRect(p.x - half, p.y - half, coreSize, coreSize);
}

/** The steady lit beacon: bright core, accent rings, and a radial beam. */
function drawLitBeacon(
  ctx: CanvasRenderingContext2D,
  a: {
    p: Projected;
    nx: number;
    ny: number;
    accentRgb: RGB;
    t: number;
    phase: number;
    coreSize: number;
    reduced: boolean;
  },
): void {
  const { p, nx, ny, accentRgb, t, phase, coreSize, reduced } = a;
  drawBeam(ctx, {
    p,
    nx,
    ny,
    accentRgb,
    length: coreSize * 7 * (0.7 + p.z * 0.3),
    baseWidth: coreSize * 0.8,
    intensity: 0.9,
  });

  // Expanding accent rings.
  if (!reduced) {
    for (let ring = 0; ring < 2; ring++) {
      const t01 = ((t + phase + ring * 1100) % 2200) / 2200;
      const ringR = coreSize * (0.9 + t01 * 3.6);
      const alpha = (1 - t01) * 0.55;
      ctx.strokeStyle = rgba(accentRgb, alpha);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Bright glow + white-hot core.
  const glowR = coreSize * 3;
  const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowR);
  glow.addColorStop(0, rgba(accentRgb, 0.95));
  glow.addColorStop(0.4, rgba(accentRgb, 0.45));
  glow.addColorStop(1, rgba(accentRgb, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2);
  ctx.fill();

  const half = coreSize / 2;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(p.x - half, p.y - half, coreSize, coreSize);
  ctx.strokeStyle = rgba(accentRgb, 1);
  ctx.lineWidth = 1.6;
  ctx.strokeRect(p.x - half - 1, p.y - half - 1, coreSize + 2, coreSize + 2);
}

/** The one-shot ignition timeline: charge → flash → beam extends → settle. */
function drawIgnition(
  ctx: CanvasRenderingContext2D,
  a: {
    p: Projected;
    nx: number;
    ny: number;
    accentRgb: RGB;
    ignT: number;
    coreSize: number;
  },
): void {
  const { p, nx, ny, accentRgb, ignT, coreSize } = a;
  const CHARGE = 560;
  const FLASH = 720;
  const fullBeam = coreSize * 7;

  // Beam extends from the flash onward.
  if (ignT >= FLASH) {
    const k = easeOutQuad(Math.min(1, (ignT - FLASH) / (IGNITION_MS - FLASH)));
    drawBeam(ctx, {
      p,
      nx,
      ny,
      accentRgb,
      length: fullBeam * k,
      baseWidth: coreSize * 0.9,
      intensity: 0.95,
    });
    // Shockwave ring rides out with the beam.
    const ringR = coreSize * (1 + k * 6);
    ctx.strokeStyle = rgba(accentRgb, (1 - k) * 0.8);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Charge: a ring contracts inward and the core brightens.
  if (ignT < CHARGE) {
    const k = ignT / CHARGE;
    const ringR = coreSize * (4.5 * (1 - k) + 0.6);
    ctx.strokeStyle = rgba(accentRgb, 0.3 + 0.6 * k);
    ctx.lineWidth = 1.5 + 2 * k;
    ctx.beginPath();
    ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
    ctx.stroke();
  }

  // White flash bloom around the charge→beam handover.
  if (ignT >= CHARGE - 120 && ignT < FLASH + 220) {
    const fk = clamp01((ignT - (CHARGE - 120)) / (FLASH + 220 - (CHARGE - 120)));
    const flashA = Math.sin(fk * Math.PI); // 0 → 1 → 0
    const flashR = coreSize * (3 + fk * 4);
    const fl = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, flashR);
    fl.addColorStop(0, `rgba(255,255,255,${(flashA * 0.95).toFixed(3)})`);
    fl.addColorStop(0.5, rgba(accentRgb, flashA * 0.6));
    fl.addColorStop(1, rgba(accentRgb, 0));
    ctx.fillStyle = fl;
    ctx.beginPath();
    ctx.arc(p.x, p.y, flashR, 0, Math.PI * 2);
    ctx.fill();
  }

  // The core, brightening to white-hot through the timeline.
  const coreK = clamp01(ignT / FLASH);
  const tone = lerpRgb(accentRgb, [255, 255, 255], coreK);
  const half = coreSize / 2;
  ctx.fillStyle = rgba(tone, 1);
  ctx.fillRect(p.x - half, p.y - half, coreSize, coreSize);
}

/* ── Satellite (Atlas node) rendering ──────────────────────────
 * Each Atlas node renders as one satellite at ORBIT_RADIUS times the
 * earth's radius, anchored over its (lat, lon). Occlusion: if the satellite's
 * 3D position is behind the earth (z < 0) *and* its projected (x, y) falls
 * within the earth disk, we skip rendering — the earth hides it. A satellite
 * with z < 0 but projected outside the disk is "above the horizon" from the
 * camera's viewpoint and still draws.
 *
 * Visuals are deliberately small and quiet: the satellites are context, not
 * the focus. A faint pulsing dot plus two crossbars + the locality label.
 */
interface SatelliteDrawArgs {
  nodes: readonly GlobeNode[];
  lonOff: number;
  pitch: number;
  cx: number;
  cy: number;
  r: number;
  accentRgb: RGB;
  t: number;
  reduced: boolean;
}

function drawSatellites(
  ctx: CanvasRenderingContext2D,
  a: SatelliteDrawArgs,
): void {
  const { nodes, lonOff, pitch, cx, cy, r, accentRgb, t, reduced } = a;
  // Cache projections so the visibility check and the draw share work.
  type Slot = { node: GlobeNode; p: Projected };
  const visible: Slot[] = [];
  for (const node of nodes) {
    const p = project(node.lat, node.lon, lonOff, pitch, cx, cy, r * ORBIT_RADIUS);
    // Behind the earth disk? Test the 2D distance from globe centre against r;
    // a satellite with z<0 whose projection lands inside the disk is occluded.
    const insideDisk = Math.hypot(p.x - cx, p.y - cy) < r;
    if (p.z < 0 && insideDisk) continue;
    visible.push({ node, p });
  }
  // Painter's algorithm: distant satellites first so a closer one overlaps.
  visible.sort((x, y) => x.p.z - y.p.z);

  for (const { node, p } of visible) {
    const phase = hashId(node.code);
    // A slow ambient breath, unique per node so they don't pulse in unison.
    const pulse = reduced
      ? 0.5
      : 0.5 + 0.5 * Math.sin((t + phase * 1000) * 0.0015);
    // Visual scale ramps with r (so satellites stay legible on small viewports)
    // and with z (closer = larger). Roughly 7-10px on the body, 22-30px wing
    // span — big enough to read as a satellite, not a stray pixel.
    const scale = Math.max(6, r * 0.018) * (0.85 + p.z * 0.35);
    const bodySize = scale;

    // Tether: a hairline radial line from the satellite back toward the
    // earth surface beneath. Reads as the satellite's "altitude shadow"
    // without committing to a transmission visual (that's per-beacon).
    const sub = project(node.lat, node.lon, lonOff, pitch, cx, cy, r);
    if (sub.z >= -0.05) {
      ctx.strokeStyle = rgba(accentRgb, 0.16 + 0.1 * p.z);
      ctx.lineWidth = 0.7;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(sub.x, sub.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Faint halo behind the body — sells the "lit" satellite read.
    const haloR = bodySize * 3.5 * (0.7 + 0.5 * pulse);
    const halo = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
    halo.addColorStop(0, rgba(accentRgb, 0.45 * pulse));
    halo.addColorStop(0.5, rgba(accentRgb, 0.18 * pulse));
    halo.addColorStop(1, rgba(accentRgb, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
    ctx.fill();

    /* Body geometry: a chunky pixel-blocky satellite.
     *   ▓▓ <── dish + antenna
     *   ██
     *  ██████   <── solar panel ─ body ─ solar panel
     *   ██
     */
    const half = bodySize / 2;
    const panelW = bodySize * 1.5;
    const panelH = bodySize * 0.55;
    const panelGap = bodySize * 0.1;

    // Solar panels: two thin rectangles flanking the body. Slightly darker
    // accent so they read as separate from the core block.
    const panelTone = lerpRgb(accentRgb, [10, 16, 22], 0.35);
    ctx.fillStyle = rgba(panelTone, 0.95);
    // Left panel.
    ctx.fillRect(
      p.x - half - panelGap - panelW,
      p.y - panelH / 2,
      panelW,
      panelH,
    );
    // Right panel.
    ctx.fillRect(p.x + half + panelGap, p.y - panelH / 2, panelW, panelH);
    // Panel grid lines: a few vertical strokes to suggest cells without
    // committing to a full texture.
    ctx.strokeStyle = rgba([10, 16, 22], 0.55);
    ctx.lineWidth = 0.7;
    for (let i = 1; i < 4; i++) {
      const lx1 = p.x - half - panelGap - panelW + (panelW / 4) * i;
      const lx2 = p.x + half + panelGap + (panelW / 4) * i;
      ctx.beginPath();
      ctx.moveTo(lx1, p.y - panelH / 2 + 0.5);
      ctx.lineTo(lx1, p.y + panelH / 2 - 0.5);
      ctx.moveTo(lx2, p.y - panelH / 2 + 0.5);
      ctx.lineTo(lx2, p.y + panelH / 2 - 0.5);
      ctx.stroke();
    }

    // Core body: the bright block. White-hot pulse so it reads as the
    // "lit" centre of the satellite.
    const coreTone = lerpRgb(accentRgb, [255, 255, 255], 0.15 + 0.25 * pulse);
    ctx.fillStyle = rgba(coreTone, 1);
    ctx.fillRect(p.x - half, p.y - half, bodySize, bodySize);
    // Subtle core outline so the body reads against the bright halo.
    ctx.strokeStyle = rgba(accentRgb, 0.85);
    ctx.lineWidth = 1;
    ctx.strokeRect(p.x - half + 0.5, p.y - half + 0.5, bodySize - 1, bodySize - 1);

    // Antenna mast + dish, mounted on top of the body. A small rectangle
    // above the core, plus a triangular dish facing up.
    const mastH = bodySize * 0.55;
    const mastW = Math.max(1, bodySize * 0.18);
    ctx.fillStyle = rgba(accentRgb, 0.9);
    ctx.fillRect(p.x - mastW / 2, p.y - half - mastH, mastW, mastH);
    const dishSize = bodySize * 0.6;
    ctx.beginPath();
    ctx.moveTo(p.x - dishSize / 2, p.y - half - mastH);
    ctx.lineTo(p.x + dishSize / 2, p.y - half - mastH);
    ctx.lineTo(p.x, p.y - half - mastH - dishSize * 0.5);
    ctx.closePath();
    ctx.fillStyle = rgba(coreTone, 0.95);
    ctx.fill();
    ctx.strokeStyle = rgba(accentRgb, 0.85);
    ctx.lineWidth = 0.8;
    ctx.stroke();

    // Antenna blink: a tiny bright dot at the dish tip that fades with the
    // pulse. Tells the eye "this thing is alive and listening."
    if (!reduced) {
      const blink = 0.4 + 0.6 * pulse;
      ctx.fillStyle = `rgba(255,255,255,${(blink * 0.95).toFixed(3)})`;
      const tipR = Math.max(1, bodySize * 0.12);
      ctx.beginPath();
      ctx.arc(p.x, p.y - half - mastH - dishSize * 0.5, tipR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Label: an "ATLAS · LOCALITY" caption so users read this as an Atlas
    // node, not just a floating city name. Suppressed for back-side
    // satellites whose body is behind the limb of the earth — keeps the
    // labels from cluttering the globe edges.
    if (p.z > 0.05) {
      const label = `ATLAS · ${node.locality.toUpperCase()}`;
      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "center";
      const labelY = p.y - half - mastH - dishSize * 0.5 - 8;
      // Soft shadow so the label reads over both space and the bright limb.
      ctx.fillStyle = "rgba(16,15,12,0.75)";
      ctx.fillText(label, p.x + 1, labelY + 1);
      ctx.fillStyle = rgba(accentRgb, 0.9);
      ctx.fillText(label, p.x, labelY);
    }
  }
}

/* ── Transmission arc (beacon → Atlas node) ────────────────────
 * The visual signature for "this beacon's heartbeat landed on this satellite."
 * Drawn only when a beacon is selected and its `lastIngestNode` matches one
 * of the rendered satellites. The path is a great-circle on the unit sphere
 * lifted linearly from radius 1 (beacon at surface) to ORBIT_RADIUS
 * (satellite). Sample with slerp, project each sample, stroke as a curve
 * with two animated packet pulses traveling along it. Reduced motion
 * collapses to a static dotted line.
 */
interface ArcDrawArgs {
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
  lonOff: number;
  pitch: number;
  cx: number;
  cy: number;
  r: number;
  accentRgb: RGB;
  t: number;
  reduced: boolean;
}

/** Number of arc samples — enough for a smooth curve at any orientation. */
const ARC_SAMPLES = 48;

/** Convert (lat, lon) on a unit sphere to a 3D direction vector. */
function unitVector(lat: number, lon: number): [number, number, number] {
  const phi = (lat * Math.PI) / 180;
  const lambda = (lon * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lambda), Math.sin(phi), cosPhi * Math.sin(lambda)];
}

/** Recover (lat, lon) from a unit direction vector — inverse of {@link unitVector}. */
function vectorLatLon(v: [number, number, number]): { lat: number; lon: number } {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  const x = v[0] / len;
  const y = v[1] / len;
  const z = v[2] / len;
  return {
    lat: (Math.asin(Math.max(-1, Math.min(1, y))) * 180) / Math.PI,
    lon: (Math.atan2(z, x) * 180) / Math.PI,
  };
}

/**
 * Resolve which node a beacon's transmission arc should travel to. Prefer the
 * recorded `lastIngestNode` (the one that actually wrote the snapshot), then
 * fall back to the nearest active node by great-circle distance. The fallback
 * is what keeps the visualisation working for pre-tracking snapshots and the
 * window between a fresh claim and the first heartbeat.
 */
function pickTransmissionTarget(
  beacon: { lat: number; lon: number; lastIngestNode?: string },
  nodes: readonly GlobeNode[],
): GlobeNode | undefined {
  if (beacon.lastIngestNode) {
    const recorded = nodes.find((n) => n.code === beacon.lastIngestNode);
    if (recorded) return recorded;
  }
  let best: GlobeNode | undefined;
  let bestDistance = Infinity;
  for (const node of nodes) {
    const d = greatCircleDistance(beacon.lat, beacon.lon, node.lat, node.lon);
    if (d < bestDistance) {
      bestDistance = d;
      best = node;
    }
  }
  return best;
}

/** Great-circle distance in unit-sphere radians (good enough for ordering). */
function greatCircleDistance(
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const ax = toRad(aLat);
  const bx = toRad(bLat);
  const dLon = toRad(bLon - aLon);
  const dot =
    Math.sin(ax) * Math.sin(bx) +
    Math.cos(ax) * Math.cos(bx) * Math.cos(dLon);
  return Math.acos(Math.max(-1, Math.min(1, dot)));
}

function drawTransmissionArc(
  ctx: CanvasRenderingContext2D,
  a: ArcDrawArgs,
): void {
  const {
    fromLat,
    fromLon,
    toLat,
    toLon,
    lonOff,
    pitch,
    cx,
    cy,
    r,
    accentRgb,
    t,
    reduced,
  } = a;

  const va = unitVector(fromLat, fromLon);
  const vb = unitVector(toLat, toLon);
  const dot = Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);

  // Pre-compute the projected samples once. Each sample carries its own
  // visibility flag (z >= 0 = front of sphere for the great-circle lift,
  // but we treat the *altitude-corrected* radius for occlusion). A point
  // is hidden when its 3D location is on the far side AND its 2D projection
  // lies within the earth disk.
  type Sample = { x: number; y: number; visible: boolean; altK: number };
  const samples: Sample[] = new Array(ARC_SAMPLES + 1);
  for (let i = 0; i <= ARC_SAMPLES; i++) {
    const k = i / ARC_SAMPLES;
    // Slerp on the unit sphere: if the endpoints are nearly identical
    // (same node = same locality as the beacon, rare but possible), fall
    // back to a straight lerp to avoid div-by-zero.
    let dir: [number, number, number];
    if (sinOmega < 1e-4) {
      dir = [va[0], va[1], va[2]];
    } else {
      const wa = Math.sin((1 - k) * omega) / sinOmega;
      const wb = Math.sin(k * omega) / sinOmega;
      dir = [
        va[0] * wa + vb[0] * wb,
        va[1] * wa + vb[1] * wb,
        va[2] * wa + vb[2] * wb,
      ];
    }
    // Altitude lerps 1 → ORBIT_RADIUS along the arc.
    const altK = 1 + (ORBIT_RADIUS - 1) * k;
    const { lat, lon } = vectorLatLon(dir);
    const p = project(lat, lon, lonOff, pitch, cx, cy, r * altK);
    const insideDisk = Math.hypot(p.x - cx, p.y - cy) < r;
    const visible = p.z >= 0 || !insideDisk;
    samples[i] = { x: p.x, y: p.y, visible, altK };
  }

  // Stroke the arc as a single path, breaking on occluded segments so a
  // satellite on the far side doesn't trail a line through the planet.
  ctx.strokeStyle = rgba(accentRgb, 0.45);
  ctx.lineWidth = 1.1;
  if (reduced) ctx.setLineDash([3, 3]);
  ctx.beginPath();
  let inStroke = false;
  for (const s of samples) {
    if (!s.visible) {
      inStroke = false;
      continue;
    }
    if (!inStroke) {
      ctx.moveTo(s.x, s.y);
      inStroke = true;
    } else {
      ctx.lineTo(s.x, s.y);
    }
  }
  ctx.stroke();
  if (reduced) {
    ctx.setLineDash([]);
    return;
  }

  // Two packet pulses chasing each other along the arc. The phase moves
  // forward at a fixed cycle so the cadence is read as "data flowing
  // upward toward the satellite."
  const PACKET_PERIOD = 1800;
  const heads = [0, 0.5]; // two staggered packets
  for (const headOffset of heads) {
    const k = ((t / PACKET_PERIOD + headOffset) % 1);
    // Trailing tail: 6 fading samples behind the head.
    const TAIL = 6;
    for (let i = 0; i < TAIL; i++) {
      const sampleK = k - i / ARC_SAMPLES;
      if (sampleK < 0 || sampleK > 1) continue;
      const idx = Math.round(sampleK * ARC_SAMPLES);
      const s = samples[idx];
      if (!s || !s.visible) continue;
      const fade = 1 - i / TAIL;
      const size = (1.6 + s.altK * 0.6) * (i === 0 ? 1 : 0.85);
      // White-hot lead, accent-tinted tail.
      ctx.fillStyle =
        i === 0
          ? `rgba(255,255,255,${(0.95 * fade).toFixed(3)})`
          : rgba(accentRgb, 0.75 * fade);
      ctx.fillRect(s.x - size / 2, s.y - size / 2, size, size);
    }
  }
}

/** A Minecraft-style beacon beam: a tapered radial column off the surface. */
function drawBeam(
  ctx: CanvasRenderingContext2D,
  a: {
    p: Projected;
    nx: number;
    ny: number;
    accentRgb: RGB;
    length: number;
    baseWidth: number;
    intensity: number;
  },
): void {
  const { p, nx, ny, accentRgb, length, baseWidth, intensity } = a;
  if (length < 1) return;
  // Perpendicular to the radial: the beam's half-width axis.
  const px = -ny;
  const py = nx;
  const bw = baseWidth / 2;
  const tw = bw * 0.3;
  const tipX = p.x + nx * length;
  const tipY = p.y + ny * length;

  const grad = ctx.createLinearGradient(p.x, p.y, tipX, tipY);
  grad.addColorStop(0, rgba(accentRgb, 0.85 * intensity));
  grad.addColorStop(0.15, `rgba(255,255,255,${(0.7 * intensity).toFixed(3)})`);
  grad.addColorStop(0.6, rgba(accentRgb, 0.4 * intensity));
  grad.addColorStop(1, rgba(accentRgb, 0));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(p.x + px * bw, p.y + py * bw);
  ctx.lineTo(p.x - px * bw, p.y - py * bw);
  ctx.lineTo(tipX - px * tw, tipY - py * tw);
  ctx.lineTo(tipX + px * tw, tipY + py * tw);
  ctx.closePath();
  ctx.fill();
}

function GlobeTooltip({
  beacon,
  accent,
}: {
  beacon: GlobeBeacon;
  accent: string;
}) {
  return (
    <div
      className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2.5 px-3.5 py-2"
      style={{
        background: "rgba(16,15,12,0.92)",
        border: `1px solid ${accent}55`,
      }}
    >
      <StatusDot tone="online" pulse size="xs" />
      <span className="font-display text-sm text-foreground">
        {beacon.name}
      </span>
      <Mono className="text-text-muted">
        {beacon.online}/{beacon.cap} · {locationLabel(beacon.communityLocation)}
      </Mono>
    </div>
  );
}

function NodeTooltip({ node, accent }: { node: GlobeNode; accent: string }) {
  return (
    <div
      className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2.5 px-3.5 py-2"
      style={{
        background: "rgba(16,15,12,0.92)",
        border: `1px solid ${accent}55`,
      }}
    >
      <span
        aria-hidden
        className="font-display text-2xs uppercase tracking-[0.1em]"
        style={{ color: accent }}
      >
        Atlas Node
      </span>
      <span className="font-display text-sm text-foreground">
        {node.locality}
      </span>
      <Mono className="text-text-muted">{node.code}</Mono>
    </div>
  );
}

/* ── FlatEarth (SVG, static) ────────────────────────────────── */

interface FlatEarthProps {
  beacons: GlobeBeacon[];
  accent: string;
  highlightId?: string;
  height: number;
  tooltipsAlwaysOn: boolean;
  reducedMotion: boolean;
}

function FlatEarth({
  beacons,
  accent,
  highlightId,
  height,
  tooltipsAlwaysOn,
  reducedMotion,
}: FlatEarthProps) {
  const w = height * 2;
  const h = height;
  const cell = h / EARTH_H;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      width={w}
      height={h}
      shapeRendering="crispEdges"
      className="block max-w-full"
    >
      <g opacity="0.18" stroke="#3a4554" strokeWidth="1">
        {[-60, -30, 0, 30, 60].map((lat) => {
          const y = ((90 - lat) / 180) * h;
          return (
            <line
              key={`lat-${lat}`}
              x1="0"
              y1={y}
              x2={w}
              y2={y}
              strokeDasharray={lat === 0 ? "0" : "2 4"}
            />
          );
        })}
        {[-120, -60, 0, 60, 120].map((lon) => {
          const x = ((lon + 180) / 360) * w;
          return (
            <line
              key={`lon-${lon}`}
              x1={x}
              y1="0"
              x2={x}
              y2={h}
              strokeDasharray="2 4"
            />
          );
        })}
      </g>
      <g
        fill="none"
        stroke="rgba(195,224,220,0.55)"
        strokeWidth={1}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {COASTLINE_LINES.map((line, i) => (
          <polyline
            key={`coast-${i}`}
            points={line
              .map((pt) => {
                const [x, y] = lonLatToXY(pt.lon, pt.lat, w, h);
                return `${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(" ")}
          />
        ))}
      </g>
      <g
        fill="none"
        stroke="rgba(195,224,220,0.22)"
        strokeWidth={0.7}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {COUNTRY_BORDER_LINES.map((line, i) => (
          <polyline
            key={`border-${i}`}
            points={line
              .map((pt) => {
                const [x, y] = lonLatToXY(pt.lon, pt.lat, w, h);
                return `${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(" ")}
          />
        ))}
      </g>
      <g>
        {beacons.map((b) => {
          if (b.lat == null || b.lon == null) return null;
          const [bx, by] = lonLatToXY(b.lon, b.lat, w, h);
          const isHi = highlightId === b.id;
          const sz = Math.max(
            cell * 0.7,
            Math.min(cell * 1.6, cell * 0.5 + b.online * 0.05),
          );
          return (
            <FlatPin
              key={b.id}
              x={bx}
              y={by}
              size={sz}
              accent={accent}
              highlight={isHi}
              live={b.isOnline !== false}
              cell={cell}
              label={b.name}
              sublabel={`${b.online}/${b.cap} · ${(b.vibe.split("·")[0] ?? b.vibe).trim()}`}
              showTooltip={isHi || tooltipsAlwaysOn}
              reducedMotion={reducedMotion}
            />
          );
        })}
      </g>
      <rect
        x="0"
        y="0"
        width={w}
        height={h}
        fill="url(#vignFlat)"
        pointerEvents="none"
      />
      <defs>
        <radialGradient id="vignFlat" cx="50%" cy="50%" r="65%">
          <stop offset="60%" stopColor="#000" stopOpacity="0" />
          <stop offset="100%" stopColor="#000" stopOpacity="0.55" />
        </radialGradient>
      </defs>
    </svg>
  );
}

interface FlatPinProps {
  x: number;
  y: number;
  size: number;
  accent: string;
  highlight: boolean;
  live: boolean;
  cell: number;
  label: string;
  sublabel: string;
  showTooltip: boolean;
  reducedMotion: boolean;
}

function FlatPin({
  x,
  y,
  size,
  accent,
  highlight,
  live,
  cell,
  label,
  sublabel,
  showTooltip,
  reducedMotion,
}: FlatPinProps) {
  const beamH = Math.min(size * 5, cell * 6);
  const dotSize = Math.max(2, size * 0.45);

  /* Offline beacons read as a dim, steady dark square with an accent outline:
     present on the map, but visibly not lit. */
  if (!live) {
    return (
      <g transform={`translate(${x},${y})`}>
        <rect
          x={-dotSize / 2}
          y={-dotSize / 2}
          width={dotSize}
          height={dotSize}
          fill="#0d141c"
          stroke={accent}
          strokeOpacity={highlight ? 0.85 : 0.35}
          strokeWidth={1}
        />
        {showTooltip ? renderFlatTooltip(label, sublabel, accent, dotSize) : null}
      </g>
    );
  }

  return (
    <g transform={`translate(${x},${y})`}>
      <circle r={size * 1.6} fill={accent} opacity={highlight ? 0.18 : 0.08}>
        {reducedMotion ? null : (
          <>
            <animate
              attributeName="r"
              values={`${size};${size * 2.4};${size}`}
              dur="2.6s"
              repeatCount="indefinite"
            />
            <animate
              attributeName="opacity"
              values="0.30;0;0.30"
              dur="2.6s"
              repeatCount="indefinite"
            />
          </>
        )}
      </circle>
      <rect
        x={-1}
        y={-beamH}
        width={2}
        height={beamH}
        fill={accent}
        opacity={highlight ? 0.7 : 0.32}
      />
      <rect
        x={-dotSize / 2}
        y={-dotSize / 2}
        width={dotSize}
        height={dotSize}
        fill="#ffffff"
        stroke={accent}
        strokeWidth={1}
      />
      {showTooltip ? renderFlatTooltip(label, sublabel, accent, dotSize) : null}
    </g>
  );
}

function renderFlatTooltip(
  label: string,
  sublabel: string,
  accent: string,
  dotSize: number,
) {
  return (
    <g transform={`translate(${dotSize + 6}, ${-dotSize / 2 - 16})`}>
      <rect
        x="0"
        y="0"
        width={label.length * 7 + 50}
        height="32"
        fill="rgba(16,15,12,0.96)"
        stroke={accent}
        strokeOpacity="0.6"
      />
      <text
        x="8"
        y="13"
        fontSize="11"
        fontFamily="ui-monospace, monospace"
        fill="#f5f7fa"
        letterSpacing="0.05em"
      >
        {label}
      </text>
      <text
        x="8"
        y="26"
        fontSize="9"
        fontFamily="ui-monospace, monospace"
        fill="#86919f"
        letterSpacing="0.05em"
      >
        {sublabel}
      </text>
    </g>
  );
}

/* ── HUD overlay (shared) ───────────────────────────────────── */

interface EarthHudProps {
  accent: string;
  beacons: GlobeBeacon[];
  highlightId?: string;
  variant: EarthVariant;
}

function EarthHud({ accent, beacons, highlightId, variant }: EarthHudProps) {
  const hi = beacons.find((b) => b.id === highlightId);
  const totalOnline = beacons.reduce((a, b) => a + b.online, 0);
  const stats = [
    { l: "Beacons", v: beacons.length },
    { l: "Online", v: totalOnline.toLocaleString("en-US") },
    {
      l: "Regions",
      v: new Set(beacons.map((b) => b.communityLocation.region)).size,
    },
  ];
  return (
    <>
      <div className="absolute left-4 top-4 z-[2] flex gap-2">
        <Badge tone="primary">
          <StatusDot tone="online" pulse size="xs" />
          Live · {beacons.length} Beacons
        </Badge>
        <Badge tone="neutral">
          <RefreshCw className="size-2.5" aria-hidden />
          30s heartbeat
        </Badge>
      </div>
      <div className="absolute right-4 top-4 z-[2] font-mono text-2xs uppercase tracking-[0.1em] text-text-faint">
        beacon atlas / live
        {variant === "globe" ? (
          <span className="ml-3 text-text-fainter">· drag to spin</span>
        ) : null}
      </div>
      <div className="absolute inset-x-4 bottom-4 z-[2] flex flex-wrap items-end justify-between gap-3">
        <div className="flex gap-7">
          {stats.map((s) => (
            <div key={s.l}>
              <span className="font-mono text-[0.625rem] tracking-[0.18em] text-text-faint">
                {s.l}
              </span>
              <div className="mt-0.5 font-display text-xl leading-none text-foreground">
                {s.v}
              </div>
            </div>
          ))}
        </div>
        {hi ? (
          <div
            className="surface flex min-w-70 items-center gap-3 px-3.5 py-2.5"
            style={{
              border: `1px solid ${accent}55`,
              background: "rgba(16,15,12,0.86)",
            }}
          >
            <StatusDot tone="online" pulse size="sm" />
            <div className="flex-1">
              <div className="font-display text-sm text-foreground">
                {hi.name}
              </div>
              <div className="font-mono text-[0.625rem] tracking-[0.08em] text-text-muted">
                {locationLabel(hi.communityLocation)} · {hi.online}/{hi.cap} on
                · {hi.vibe}
              </div>
            </div>
            <span
              className="font-display text-xs uppercase tracking-[0.1em]"
              style={{ color: accent }}
            >
              visit →
            </span>
          </div>
        ) : null}
      </div>
    </>
  );
}

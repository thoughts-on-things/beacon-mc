"use client";

import * as React from "react";

import { cn } from "./cn";

/**
 * Minecraft head rendering, sourced from a raw 64×64 skin PNG (`src`) and
 * cropped entirely in CSS — no third-party head renderer.
 *
 * Two components share one cropping technique:
 *  - {@link PlayerFace}: a flat front-of-head tile (base face + hat overlay)
 *    for list/roster avatars. Pure CSS, no JS, cheap to render in bulk.
 *  - {@link MinecraftHead}: a 3D head built from the six skin faces + the hat
 *    overlay layer, with drag-to-rotate inertia. For focal spots only — it runs
 *    a requestAnimationFrame loop, so don't scatter dozens on a page.
 *
 * Skin texture layout (in 8px skin pixels), base layer then hat overlay (+32x):
 *   top (8,0) bottom (16,0) right (0,8) front (8,8) left (16,8) back (24,8)
 *   hat: top (40,0) bottom (48,0) right (32,8) front (40,8) left (48,8) back (56,8)
 */

type FaceName = "front" | "back" | "right" | "left" | "top" | "bottom";

interface FaceDef {
  layer: "base" | "hat";
  name: FaceName;
  /** skin-pixel offset of the region's top-left corner */
  rx: number;
  ry: number;
  /** face shading (lit from upper-front) */
  brightness: number;
}

// Per-face shading so the cube reads as 3D under a soft upper-front light.
const SHADE: Record<FaceName, number> = {
  top: 1.18,
  front: 1.0,
  right: 0.8,
  left: 0.76,
  back: 0.68,
  bottom: 0.5,
};

const FACES: FaceDef[] = [
  { layer: "base", name: "top", rx: 8, ry: 0, brightness: SHADE.top },
  { layer: "base", name: "bottom", rx: 16, ry: 0, brightness: SHADE.bottom },
  { layer: "base", name: "right", rx: 0, ry: 8, brightness: SHADE.right },
  { layer: "base", name: "left", rx: 16, ry: 8, brightness: SHADE.left },
  { layer: "base", name: "front", rx: 8, ry: 8, brightness: SHADE.front },
  { layer: "base", name: "back", rx: 24, ry: 8, brightness: SHADE.back },
  { layer: "hat", name: "top", rx: 40, ry: 0, brightness: SHADE.top },
  { layer: "hat", name: "bottom", rx: 48, ry: 0, brightness: SHADE.bottom },
  { layer: "hat", name: "right", rx: 32, ry: 8, brightness: SHADE.right },
  { layer: "hat", name: "left", rx: 48, ry: 8, brightness: SHADE.left },
  { layer: "hat", name: "front", rx: 40, ry: 8, brightness: SHADE.front },
  { layer: "hat", name: "back", rx: 56, ry: 8, brightness: SHADE.back },
];

/** CSS transform that places a face on the cube of edge `size`, `depth` out. */
function faceTransform(name: FaceName, depth: number): string {
  switch (name) {
    case "front":
      return `translateZ(${depth}px)`;
    case "back":
      return `rotateY(180deg) translateZ(${depth}px)`;
    case "right":
      return `rotateY(90deg) translateZ(${depth}px)`;
    case "left":
      return `rotateY(-90deg) translateZ(${depth}px)`;
    case "top":
      return `rotateX(90deg) translateZ(${depth}px)`;
    case "bottom":
      return `rotateX(-90deg) translateZ(${depth}px)`;
  }
}

function faceStyle(face: FaceDef, src: string, size: number): React.CSSProperties {
  const u = size / 8; // one skin pixel at render scale
  const half = size / 2;
  // Hat overlay floats just outside the base cube so transparent hat pixels
  // reveal the head beneath without z-fighting.
  const depth = face.layer === "hat" ? half + size * 0.035 : half;
  return {
    position: "absolute",
    inset: 0,
    width: size,
    height: size,
    backgroundImage: `url("${src}")`,
    backgroundRepeat: "no-repeat",
    backgroundSize: `${size * 8}px ${size * 8}px`,
    backgroundPosition: `${-face.rx * u}px ${-face.ry * u}px`,
    imageRendering: "pixelated",
    backfaceVisibility: "hidden",
    transform: faceTransform(face.name, depth),
    filter: `brightness(${face.brightness})`,
  };
}

// ---- Flat face tile (list avatars) -----------------------------------------

export interface PlayerFaceProps
  extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Raw 64×64 skin PNG URL. */
  src: string;
  /** Optional edge length in px. When omitted, the box is sized by `className`
   *  (e.g. Tailwind `size-6`) or the parent — the crop is size-agnostic. */
  size?: number;
  /** Accessible label; empty string renders it decorative. */
  alt?: string;
}

// Percentage-based crop so the face fills whatever box it's given. The skin is
// 8 head-pixels wide; showing one 8px region means scaling the 64px skin to 8×
// the box (800%). A region at skin-pixel `p` maps to `p / (64 - 8)` = p/56 of
// the positionable range. Front face starts at x=8; the hat overlay at x=40.
const FACE_POS = `${(8 / 56) * 100}% ${(8 / 56) * 100}%`;
const HAT_POS = `${(40 / 56) * 100}% ${(8 / 56) * 100}%`;

/**
 * Flat front-of-head tile: base face with the hat overlay stacked on top via
 * two CSS background layers (the hat's transparent pixels show the face). Zero
 * JS — safe to render in long lists. Crop is percentage-based, so it stays
 * correct at any rendered size and never fights a Tailwind size class.
 */
export const PlayerFace = React.forwardRef<HTMLSpanElement, PlayerFaceProps>(
  ({ src, size, alt = "", className, style, ...props }, ref) => {
    return (
      <span
        ref={ref}
        role="img"
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
        // No baked-in chrome: callers bring their own ring/shape/shadow via
        // className, exactly as they did with the <img> this replaces.
        className={cn("inline-block shrink-0", className)}
        style={{
          ...(size != null ? { width: size, height: size } : {}),
          // First layer (hat) renders on top of the second (base face).
          backgroundImage: `url("${src}"), url("${src}")`,
          backgroundRepeat: "no-repeat, no-repeat",
          backgroundSize: "800% 800%, 800% 800%",
          backgroundPosition: `${HAT_POS}, ${FACE_POS}`,
          imageRendering: "pixelated",
          ...style,
        }}
        {...props}
      />
    );
  },
);
PlayerFace.displayName = "PlayerFace";

// ---- 3D head (focal spots) -------------------------------------------------

export interface MinecraftHeadProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  /** Raw 64×64 skin PNG URL. */
  src: string;
  /** Cube edge length in px. */
  size?: number;
  /** Enable drag-to-rotate with inertia. Off = a static 3/4 pose. */
  interactive?: boolean;
  /** Resting downward tilt in degrees. */
  restPitch?: number;
  /** Accessible label. */
  alt?: string;
}

const SENS = 0.5; // deg of rotation per px dragged
const FRICTION = 0.94; // post-fling yaw decay
const IDLE_YAW = 0.12; // gentle perpetual spin the fling settles into
const PITCH_MIN = -78;
const PITCH_MAX = 78;

/**
 * 3D Minecraft head with drag-to-rotate inertia. Release mid-drag and the yaw
 * keeps spinning, decaying toward a gentle idle drift; the pitch eases back to
 * `restPitch`. SSR-safe: all pointer/rAF wiring lives in an effect, and the
 * initial markup is a static posed cube.
 */
export function MinecraftHead({
  src,
  size = 96,
  interactive = true,
  restPitch = -12,
  alt = "",
  className,
  style,
  ...props
}: MinecraftHeadProps) {
  const sceneRef = React.useRef<HTMLDivElement>(null);
  const headRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!interactive) return;
    const scene = sceneRef.current;
    const head = headRef.current;
    if (!scene || !head) return;

    let rotX = restPitch;
    let rotY = 20;
    let velY = IDLE_YAW;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let lastT = 0;
    let vSample = 0;
    let raf = 0;

    const apply = () => {
      head.style.transform = `rotateX(${rotX}deg) rotateY(${rotY}deg)`;
    };

    const onDown = (e: PointerEvent) => {
      dragging = true;
      vSample = 0;
      velY = 0;
      lastX = e.clientX;
      lastY = e.clientY;
      lastT = performance.now();
      scene.style.cursor = "grabbing";
      try {
        scene.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic / unsupported pointer */
      }
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      const now = performance.now();
      const dt = Math.max(1, now - lastT);
      rotY += dx * SENS;
      rotX = Math.min(PITCH_MAX, Math.max(PITCH_MIN, rotX - dy * SENS));
      vSample = ((dx * SENS) / dt) * 16; // normalize to ~deg/frame
      lastX = e.clientX;
      lastY = e.clientY;
      lastT = now;
      apply();
    };
    const onUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      velY = vSample; // hand momentum to the loop
      scene.style.cursor = "grab";
      try {
        scene.releasePointerCapture(e.pointerId);
      } catch {
        /* no-op */
      }
    };

    const frame = () => {
      if (!dragging) {
        rotY += velY;
        velY = velY * FRICTION + IDLE_YAW * (1 - FRICTION);
        rotX += (restPitch - rotX) * 0.06;
        apply();
      }
      raf = requestAnimationFrame(frame);
    };

    scene.addEventListener("pointerdown", onDown);
    scene.addEventListener("pointermove", onMove);
    scene.addEventListener("pointerup", onUp);
    scene.addEventListener("pointercancel", onUp);
    apply();
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      scene.removeEventListener("pointerdown", onDown);
      scene.removeEventListener("pointermove", onMove);
      scene.removeEventListener("pointerup", onUp);
      scene.removeEventListener("pointercancel", onUp);
    };
  }, [interactive, restPitch]);

  return (
    <div
      ref={sceneRef}
      role="img"
      aria-label={alt || undefined}
      aria-hidden={alt ? undefined : true}
      className={cn("grid place-items-center select-none", className)}
      style={{
        perspective: size * 5,
        width: size * 1.7,
        height: size * 1.7,
        cursor: interactive ? "grab" : undefined,
        touchAction: interactive ? "none" : undefined,
        ...style,
      }}
      {...props}
    >
      <div
        ref={headRef}
        style={{
          position: "relative",
          width: size,
          height: size,
          transformStyle: "preserve-3d",
          transform: `rotateX(${restPitch}deg) rotateY(20deg)`,
          willChange: "transform",
        }}
      >
        {FACES.map((face) => (
          <div
            key={`${face.layer}-${face.name}`}
            style={faceStyle(face, src, size)}
          />
        ))}
      </div>
    </div>
  );
}

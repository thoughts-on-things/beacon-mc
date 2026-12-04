"use client";

import { useEffect, useRef } from "react";
import { Compass, Download, Library, Play, Search, Settings } from "lucide-react";

import { BeaconMark } from "./beacon-mark";

/**
 * A faithful-but-evocative 3D mockup of the Beacon Launcher window for the
 * marketing + member pages. It is rendered live (not a screenshot) so it can't
 * go stale on the notarized-build cadence, stays crisp at any DPI, and can
 * animate from the inside — the install bar fills and the live dot pulses,
 * which is what makes it read "alive" rather than "a picture".
 *
 * The resting composition is the hero: the tilt, idle float, and pointer
 * parallax are pure enhancement, layered on top and fully degraded for touch
 * and `prefers-reduced-motion`, who all see the (still gorgeous) static frame.
 *
 * `compact` is the teaser fit: a touch smaller with a gentler tilt so it sits
 * beside the copy rather than commanding the frame. It stays ≥520px so the
 * inner two-column layout (whose breakpoints are viewport-keyed, not
 * container-keyed) never crams on a desktop viewport.
 *
 * Lives in `@thoughts-on-things/beacon-ui` so the Atlas marketing pages and the per-beacon web
 * app render the identical window; the float/install animation tokens it
 * consumes ship in `theme.css` alongside it.
 */
export function LauncherPreview({ compact = false }: { compact?: boolean }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const raf = useRef<number | null>(null);

  // Pointer parallax. Driven by direct style writes coalesced into a single
  // rAF — never React state — so tracking the cursor doesn't re-render the
  // mockup subtree 60×/sec. CSS consumes `--rx`/`--ry`; the static frame holds
  // its resting tilt via the var fallbacks until (and unless) JS engages.
  useEffect(() => {
    const stage = stageRef.current;
    const card = cardRef.current;
    if (!stage || !card) return;

    // `motion-safe:` only gates CSS-class animations; the JS handler needs its
    // own guard. Skip on coarse pointers (touch) too — parallax there is dead
    // weight, and the resting frame already stands on its own.
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fine = window.matchMedia("(pointer: fine)");
    if (reduce.matches || !fine.matches) return;

    const onMove = (e: PointerEvent) => {
      const rect = stage.getBoundingClientRect();
      const px = (e.clientX - rect.left) / rect.width - 0.5; // -0.5..0.5
      const py = (e.clientY - rect.top) / rect.height - 0.5;
      if (raf.current != null) return;
      raf.current = requestAnimationFrame(() => {
        raf.current = null;
        card.style.setProperty("--ry", `${px * 9}deg`);
        card.style.setProperty("--rx", `${-py * 7}deg`);
      });
    };
    const onLeave = () => {
      if (raf.current != null) cancelAnimationFrame(raf.current);
      raf.current = null;
      card.style.setProperty("--ry", "0deg");
      card.style.setProperty("--rx", "0deg");
    };

    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerleave", onLeave);
    return () => {
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerleave", onLeave);
      if (raf.current != null) cancelAnimationFrame(raf.current);
    };
  }, []);

  return (
    <div
      ref={stageRef}
      // A decorative illustration with no interactive elements — hide its mock
      // copy ("Library", "Aurora SMP", …) from the accessibility tree so it
      // isn't read as noise.
      aria-hidden
      className={`relative mx-auto w-full max-sm:overflow-hidden ${compact ? "max-w-[520px]" : "max-w-[620px]"}`}
      style={{ perspective: "1600px" }}
    >
      {/* Ambient halo behind the window. Large and soft so it melts into the
          hero canvas rather than reading as a blob. Static (no animated
          filter/shadow) so it never repaints during the float/parallax. In
          `compact` it pulls in so it doesn't bleed past the teaser card. */}
      <div
        className={`pointer-events-none absolute -z-10 inset-0 ${compact ? "sm:-inset-10" : "sm:-inset-16"}`}
        style={{
          background:
            "radial-gradient(68% 62% at 60% 40%, rgba(var(--accent-rgb),0.16), transparent 74%), radial-gradient(56% 56% at 26% 82%, rgba(var(--info-rgb),0.08), transparent 76%)",
        }}
        aria-hidden
      />

      <div className="motion-safe:animate-(--animate-launcher-float)">
        <div
          ref={cardRef}
          className="relative overflow-hidden rounded-[10px] border border-border-strong"
          style={{
            transformStyle: "preserve-3d",
            transform: compact
              ? "rotateX(calc(4deg + var(--rx, 0deg))) rotateY(calc(-9deg + var(--ry, 0deg)))"
              : "rotateX(calc(5deg + var(--rx, 0deg))) rotateY(calc(-11deg + var(--ry, 0deg)))",
            transition: "transform 260ms var(--ease-emphasized)",
            // Use the raw surface token, not `var(--color-card)`: the semantic
            // `--color-*` tokens are emitted by `@theme inline` as fixed
            // literals resolved against `:root`, so they don't respond when a
            // light page wraps this mockup in a dark scope (atlas's
            // `.atlas-dark`). `--bg-panel` is the live raw var both the dark
            // `:root` and `.atlas-dark` set, so the window tracks the real
            // (always-dark) launcher instead of going white on the light Atlas.
            background: "var(--bg-panel)",
            boxShadow:
              "var(--shadow-window), 0 0 0 1px rgba(var(--accent-rgb),0.06), inset 0 1px 0 rgba(255,255,255,0.04)",
          }}
        >
          <TitleBar />
          <div className="grid grid-cols-[132px_1fr] sm:grid-cols-[156px_1fr]">
            <SidebarMock />
            <MainMock />
          </div>
        </div>
      </div>
    </div>
  );
}

function TitleBar() {
  return (
    <div className="flex h-9 items-center gap-2 border-b border-border-strong bg-black/25 px-3.5">
      {/* Authentic macOS traffic lights — real window-chrome colors, not
          Beacon palette, so the mockup reads as a native app window. */}
      <span className="flex gap-1.5" aria-hidden>
        <i className="size-2.5 rounded-full bg-[#ff5f57]" />
        <i className="size-2.5 rounded-full bg-[#febc2e]" />
        <i className="size-2.5 rounded-full bg-[#28c840]" />
      </span>
      <span className="flex-1 text-center font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
        Beacon Launcher
      </span>
      <span className="w-9" aria-hidden />
    </div>
  );
}

const NAV = [
  { label: "Library", icon: Library, active: true },
  { label: "Browse servers", icon: Compass, active: false },
  { label: "Downloads", icon: Download, active: false },
] as const;

function SidebarMock() {
  return (
    <nav className="flex flex-col gap-3 border-r border-border-strong bg-black/20 p-3">
      <div className="flex items-center gap-2 px-1">
        <BeaconMark size={18} />
        <div className="leading-tight">
          <div className="font-display text-xs text-foreground">Beacon</div>
          <div className="font-pixel text-[0.6rem] uppercase tracking-[0.16em] text-text-faint">
            Launcher
          </div>
        </div>
      </div>

      <div className="mt-1 flex flex-col gap-0.5">
        {NAV.map((item) => (
          <div
            key={item.label}
            className={
              item.active
                ? "flex items-center gap-2 rounded-[3px] border-l-2 border-primary bg-primary/12 px-2 py-1.5 text-[0.6rem] font-medium text-primary"
                : "flex items-center gap-2 rounded-[3px] border-l-2 border-transparent px-2 py-1.5 text-[0.6rem] text-text-muted"
            }
          >
            <item.icon className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{item.label}</span>
          </div>
        ))}
      </div>

      <div className="mt-auto flex flex-col gap-2">
        <div className="flex items-center gap-2 px-2 py-1.5 text-[0.6rem] text-text-muted">
          <Settings className="size-3 shrink-0" aria-hidden />
          <span>Settings</span>
        </div>
        <div className="flex items-center gap-2 rounded-[3px] border border-border-strong bg-black/20 px-2 py-1.5">
          <span
            className="grid size-5 shrink-0 place-items-center rounded-[2px] font-display text-[0.55rem] text-primary-foreground"
            style={{
              background:
                "linear-gradient(140deg,var(--color-mc-grass),var(--color-mc-diamond))",
            }}
            aria-hidden
          >
            C
          </span>
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[0.6rem] font-medium text-foreground">
              chloe_b
            </div>
            <div className="truncate text-[0.5rem] text-text-faint">
              Microsoft account
            </div>
          </div>
        </div>
      </div>
    </nav>
  );
}

function MainMock() {
  return (
    // `min-w-0` lets this `1fr` grid track shrink below its content's intrinsic
    // width so the inner truncation works instead of overflowing (and being
    // clipped by the window's `overflow-hidden`) in the narrow mobile preview.
    <div className="flex min-w-0 flex-col gap-3 p-3.5">
      {/* Page head: title + a faux search field. */}
      <div className="flex items-center gap-2">
        <h3 className="font-display text-sm text-foreground">
          Library
        </h3>
        {/* The faux search needs the wide-window layout; in the stacked mobile
            preview the window is too narrow for it, so it would clip. */}
        <div className="ml-auto hidden items-center gap-1.5 rounded-[3px] border border-border-strong bg-black/20 px-2 py-1 sm:flex">
          <Search className="size-2.5 text-text-faint" aria-hidden />
          <span className="text-[0.55rem] text-text-faint">Search servers</span>
        </div>
      </div>

      <GlobeHeroMock />

      <div className="flex items-center justify-between">
        <span className="font-pixel text-[0.6rem] uppercase tracking-[0.12em] text-text-faint">
          Installed
        </span>
        <span className="text-[0.55rem] text-text-faint">3 servers</span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <ServerCard
          glyph="HB"
          gradient="linear-gradient(140deg,var(--color-mc-diamond),var(--color-mc-grass))"
          name="Hermit Block"
          loader="Fabric"
          version="1.21.1"
          online="18/40"
        />
        <ServerCard
          glyph="VH"
          gradient="linear-gradient(140deg,#fbbf24,#f97316)"
          name="Vault Hunters"
          loader="Forge"
          version="1.20.1"
          lastPlayed="2h ago"
        />
      </div>

      <InstallStrip />
    </div>
  );
}

/** The Library's signature moment, mirrored from the real launcher: the live
 *  Atlas globe inside a cinematic banner, focused on your most-recently-played
 *  server with a big Play. Here the globe is a stylized CSS sphere (the real
 *  app renders the shared <LiveEarth>), so the marketing window reads as the
 *  actual Library rather than a generic featured card. */
function GlobeHeroMock() {
  return (
    <div
      className="relative overflow-hidden rounded-[6px] border border-primary/25 p-3.5"
      style={{
        background:
          "radial-gradient(130% 130% at 84% -16%, rgba(var(--accent-rgb),0.20), transparent 56%), linear-gradient(150deg, rgba(var(--info-rgb),0.06), transparent 52%), var(--bg-panel)",
      }}
    >
      {/* Stylized globe disc, bleeding off the top-right corner. A radial
          sphere shade + a few meridian/parallel rings + a glowing beacon pin. */}
      <div
        className="pointer-events-none absolute -right-7 -top-8 size-36 rounded-full"
        style={{
          background:
            "radial-gradient(circle at 36% 30%, rgba(var(--accent-rgb),0.28), transparent 62%), radial-gradient(circle at 64% 72%, rgba(var(--info-rgb),0.12), transparent 60%)",
          boxShadow:
            "inset 0 0 26px rgba(0,0,0,0.55), inset 0 0 0 1px rgba(var(--accent-rgb),0.18)",
        }}
        aria-hidden
      >
        <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-primary/15" />
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-primary/15" />
        <span className="absolute inset-y-2 left-1/2 w-3/5 -translate-x-1/2 rounded-[50%] border border-primary/12" />
        <span className="absolute inset-y-2 left-1/2 w-1/4 -translate-x-1/2 rounded-[50%] border border-primary/10" />
        <span className="absolute left-[40%] top-[36%] size-1.5 rounded-full bg-primary shadow-[0_0_8px_2px_rgba(var(--accent-rgb),0.7)] motion-safe:animate-(--animate-pixel-pulse)" />
        <span className="absolute left-[58%] top-[56%] size-1 rounded-full bg-mc-diamond/80" />
      </div>

      {/* Overlay content. Capped width so it never collides with the disc. */}
      <div className="relative max-w-[74%]">
        <div className="flex items-center gap-1.5 font-pixel text-[0.6rem] uppercase tracking-[0.16em] text-primary">
          <span className="size-1.5 rounded-full bg-primary motion-safe:animate-(--animate-pixel-pulse)" />
          Continue playing
        </div>
        <div className="mt-1 truncate font-display text-base text-foreground">
          Aurora SMP
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.55rem] text-text-muted">
          <span className="inline-flex items-center gap-1 text-text-secondary">
            <span className="size-1.5 rounded-full bg-primary" />
            18/40 online
          </span>
          <span className="rounded-[2px] bg-secondary/50 px-1 py-px">
            Fabric 1.21.1
          </span>
          <span className="rounded-[2px] bg-secondary/50 px-1 py-px">
            N. America
          </span>
        </div>
        <div className="mt-2.5 flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-[3px] bg-primary px-3 py-1.5 text-[0.65rem] font-semibold text-primary-foreground">
            <Play className="size-3 fill-current" aria-hidden />
            Play
          </span>
          <span className="hidden rounded-[3px] border border-border-strong px-2.5 py-1.5 text-[0.6rem] text-text-secondary sm:inline">
            Server page
          </span>
        </div>
      </div>

      {/* Telemetry readout, like the real hero's LAT/LON/INGEST strip. */}
      <div className="relative mt-3 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[0.5rem] text-text-faint">
        <span>
          LAT <b className="font-semibold text-text-secondary">41.88°</b>
        </span>
        <span>
          LON <b className="font-semibold text-text-secondary">-87.63°</b>
        </span>
        <span className="text-primary/75">INGEST · ORD CHICAGO</span>
      </div>
    </div>
  );
}

function ServerCard({
  glyph,
  gradient,
  name,
  loader,
  version,
  online,
  lastPlayed,
}: {
  glyph: string;
  gradient: string;
  name: string;
  loader: string;
  version: string;
  online?: string;
  lastPlayed?: string;
}) {
  return (
    <div className="flex items-center gap-2 rounded-[4px] border border-border-strong bg-black/15 p-2">
      <span
        className="grid size-7 shrink-0 place-items-center rounded-[2px] font-display text-[0.6rem] text-primary-foreground"
        style={{ background: gradient }}
        aria-hidden
      >
        {glyph}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.62rem] font-medium text-foreground">
          {name}
        </div>
        <div className="mt-0.5 flex items-center gap-1">
          <span className="rounded-[2px] bg-secondary/50 px-1 py-px text-[0.5rem] text-text-muted">
            {loader}
          </span>
          <span className="rounded-[2px] bg-secondary/50 px-1 py-px text-[0.5rem] text-text-muted">
            {version}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-1 text-[0.5rem] text-text-faint">
          {online ? (
            <>
              <span className="size-1.5 rounded-full bg-primary motion-safe:animate-(--animate-pixel-pulse)" />
              {online}
            </>
          ) : (
            <span>Last played {lastPlayed}</span>
          )}
        </div>
      </div>
      <span
        className="grid size-6 shrink-0 place-items-center rounded-[2px] border border-primary/40 bg-primary/15 text-primary"
        aria-hidden
      >
        <Play className="size-2.5 fill-current" />
      </span>
    </div>
  );
}

/** The "alive" detail: an install in progress, fetching mods and provisioning
 *  the loader + Java — the work the launcher does so the player doesn't. */
function InstallStrip() {
  return (
    <div className="flex flex-col gap-1.5 rounded-[4px] border border-border-strong bg-black/15 p-2.5">
      <div className="flex items-center gap-2 text-[0.55rem]">
        <Download className="size-2.5 shrink-0 text-primary" aria-hidden />
        <span className="truncate font-medium text-text-secondary">
          Installing Stoneworks
        </span>
        <span className="ml-auto shrink-0 whitespace-nowrap text-text-faint">
          Fabric 0.16.9 · Java 21
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-black/40">
        <div
          className="h-full rounded-full bg-primary motion-safe:animate-(--animate-launcher-install)"
          style={{ transformOrigin: "left", transform: "scaleX(0.4)" }}
        />
      </div>
    </div>
  );
}

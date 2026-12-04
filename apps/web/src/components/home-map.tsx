"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowUpRight, MapPinned } from "lucide-react";

import { BeaconMark, cn } from "@thoughts-on-things/beacon-ui";

const Viewer = dynamic(() => import("./vantage-viewer-inner"), { ssr: false });

export type HomeVantage = { manifestUrl: string; rendered: boolean; live: boolean };

type ViewerState = "waiting" | "loading" | "ready" | "error";

/**
 * The home "window" onto the world. A framed preview, not the page: the
 * welcome card and live board stand on their own whether or not a render
 * exists. The WebGL viewer (and its three.js chunk) only mounts once the
 * window nears the viewport, so on a phone, where it sits below the Play
 * card, nobody pays for it until they scroll. The whole tile links to /map
 * and the canvas takes no pointer input, so touch-scrolling past it never
 * gets captured as an orbit drag.
 */
export function HomeMapWindow({
  vantage,
  isAdmin,
  pending = false,
  className,
}: {
  vantage: HomeVantage | null;
  isAdmin: boolean;
  /** The server is still resolving which world to show. */
  pending?: boolean;
  className?: string;
}) {
  const ref = React.useRef<HTMLAnchorElement>(null);
  const [state, setState] = React.useState<ViewerState>("waiting");
  const rendered = vantage?.rendered ?? false;

  React.useEffect(() => {
    const el = ref.current;
    if (!rendered || !el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setState((s) => (s === "waiting" ? "loading" : s));
          io.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [rendered]);

  const showViewer = rendered && vantage && state !== "waiting" && state !== "error";
  const empty = !pending && (!rendered || state === "error");

  return (
    <Link
      ref={ref}
      href="/map"
      aria-label="Open the world map"
      className={cn(
        "group relative isolate block overflow-hidden rounded-lg border border-border-strong bg-muted shadow-(--shadow-block-md)",
        "before:pointer-events-none before:absolute before:inset-0 before:z-20 before:rounded-lg before:shadow-(--shadow-bevel)",
        "transition-shadow duration-(--duration-fast) hover:shadow-(--shadow-block-lg)",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      {showViewer ? (
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <Viewer
            manifestUrl={vantage.manifestUrl}
            live={vantage.live}
            controls={false}
            view="orbit"
            ambientLight={0}
            renderScale={1}
            onLoad={() => setState("ready")}
            onError={() => setState("error")}
          />
        </div>
      ) : null}

      {empty ? (
        <MapPlaceholder
          title={state === "error" ? "Map couldn't load" : "No map yet"}
          body={
            state === "error"
              ? "Open the full map to retry."
              : isAdmin
                ? "Render the world from Admin, then it shows up here."
                : "The world map appears here once it's rendered."
          }
        />
      ) : state !== "ready" ? (
        <MapLoading />
      ) : null}

      {/* Legibility scrim for the corner chrome; the terrain stays the hero. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 z-10 bg-gradient-to-t from-background/80 via-transparent to-background/40" />

      <div className="absolute inset-x-0 top-0 z-10 flex items-center gap-2 p-3">
        <span className="inline-flex items-center gap-1.5 rounded-block border border-border-strong bg-card/90 px-2 py-1 font-pixel text-2xs uppercase tracking-[0.14em] text-text-secondary">
          <MapPinned aria-hidden className="size-3.5 text-primary" />
          World map
        </span>
        {vantage?.live && rendered ? (
          <span className="rounded-block border border-primary/45 bg-primary/15 px-1.5 py-1 font-pixel text-2xs uppercase tracking-[0.14em] text-accent-foreground">
            Live
          </span>
        ) : null}
      </div>

      <span className="absolute bottom-3 right-3 z-10 inline-flex items-center gap-1 rounded border border-border-strong bg-card/90 px-3 py-1.5 text-sm font-medium text-foreground transition-colors duration-(--duration-fast) group-hover:border-primary/50 group-hover:text-accent-foreground">
        Open map
        <ArrowUpRight aria-hidden className="size-4 transition-transform duration-(--duration-fast) group-hover:-translate-y-px group-hover:translate-x-px" />
      </span>
    </Link>
  );
}

function MapLoading() {
  return (
    <div aria-hidden className="absolute inset-0 grid place-items-center">
      <div className="flex flex-col items-center gap-3 text-text-faint">
        <BeaconMark size={28} className="animate-(--animate-pixel-pulse)" />
        <span className="font-pixel text-2xs uppercase tracking-[0.16em]">Loading terrain</span>
      </div>
    </div>
  );
}

function MapPlaceholder({ title, body }: { title: string; body: string }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-[linear-gradient(var(--color-border)_1px,transparent_1px),linear-gradient(90deg,var(--color-border)_1px,transparent_1px)] bg-[size:24px_24px] p-6">
      <div className="flex max-w-56 flex-col items-center gap-2 text-center">
        <BeaconMark size={32} />
        <p className="mt-1 font-display text-base font-semibold text-foreground">{title}</p>
        <p className="text-xs text-text-muted">{body}</p>
      </div>
    </div>
  );
}

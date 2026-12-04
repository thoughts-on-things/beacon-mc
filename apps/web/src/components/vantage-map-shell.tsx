"use client";

// Full-viewport shell for Beacon's only map renderer. Vantage owns the WebGL
// scene and its complete viewer toolset; Beacon owns authenticated transport,
// renderer lifecycle, manifest refreshes, and the loading/status experience.

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Box,
  Layers3,
  MapPinned,
  Monitor,
  RefreshCw,
  Sparkles,
  Trees,
  Users,
} from "lucide-react";

import { Button, cn } from "@thoughts-on-things/beacon-ui";
import { usePoll } from "@/lib/use-poll";
import {
  MapStatusBanner,
  formatAgo,
  type MapStatus,
} from "./map-status-banner";
import type { VantageTelemetry } from "./vantage-viewer-inner";

// The viewer engine is WebGL-only; skip SSR entirely.
const VantageViewerInner = dynamic(() => import("./vantage-viewer-inner"), {
  ssr: false,
});

export function VantageMapShell({
  worldName,
  manifestUrl,
  rendered,
  live = false,
  mapStatus,
  defaultFlatView,
  ambientLight,
  defaultResolution,
  livePlayers,
  desktopClients,
}: {
  worldName: string | null;
  manifestUrl: string | null;
  rendered: boolean;
  // Live mode streams the `vantage server` sidecars through the /map-app/live
  // proxy: the viewer polls the dynamic manifest itself and swaps only
  // changed tile revisions, so the shell must not remount it per manifest
  // change the way it does for one-shot batch renders.
  live?: boolean;
  mapStatus: MapStatus;
  defaultFlatView: boolean;
  ambientLight: number;
  defaultResolution: number;
  // Whether admin-rpc is publishing the online roster. Passing it through
  // rather than letting the viewer discover the feed saves three failed
  // polls per load on a beacon whose operator turned live players off.
  livePlayers: boolean;
  // Whether this beacon lets players open the world in Vantage Desktop. Only
  // decides whether to offer the link — /map/connect gates itself.
  desktopClients: boolean;
}) {
  const [loaded, setLoaded] = React.useState(false);
  const [viewerError, setViewerError] = React.useState<Error | null>(null);
  const [telemetry, setTelemetry] = React.useState<VantageTelemetry | null>(
    null,
  );
  const [status, setStatus] = React.useState(mapStatus);
  const [manifestReady, setManifestReady] = React.useState(rendered);
  const [viewerRevision, setViewerRevision] = React.useState(0);
  const manifestFingerprint = React.useRef<string | null>(null);

  const restartViewer = React.useCallback(() => {
    setViewerError(null);
    setTelemetry(null);
    setLoaded(false);
    setViewerRevision((revision) => revision + 1);
  }, []);

  // Probe until the first manifest exists, then keep watching its ETag. A newly
  // completed batch render remounts the viewer automatically, so an open map
  // picks up explored terrain without requiring a page refresh. A live world
  // needs neither: once the viewer mounts it polls the dynamic manifest itself
  // and replaces changed tiles in place, so the probe stops.
  usePoll(
    async () => {
      if (manifestUrl === null) return;
      try {
        const response = await fetch(manifestUrl, {
          method: "HEAD",
          cache: "no-store",
        });
        if (!response.ok) return;
        setManifestReady(true);
        if (live) return;
        const fingerprint = response.headers.get("etag");
        if (!fingerprint) return;
        if (manifestFingerprint.current === null) {
          manifestFingerprint.current = fingerprint;
        } else if (manifestFingerprint.current !== fingerprint) {
          manifestFingerprint.current = fingerprint;
          restartViewer();
        }
      } catch {
        // A transient miss is expected while a render swaps its output. The
        // current view remains usable and the next foreground poll retries.
      }
    },
    manifestReady ? 15_000 : 4_000,
    { enabled: manifestUrl !== null && !(live && manifestReady), immediate: true },
  );

  const showViewer =
    manifestReady && manifestUrl !== null && viewerError === null;

  // One status poll feeds the whole surface: the world plate's freshness,
  // the problem banner, and the serving-mode drift check. The serving mode
  // is decided server-side per page render — if it flips while the viewer
  // isn't up (admin toggled modes, supervisor fell back to scheduled, live
  // sidecar came online mid-boot), re-render the page so the manifest URL
  // and live wiring follow.
  const router = useRouter();
  usePoll(async () => {
    try {
      const response = await fetch("/api/live/map", { cache: "no-store" });
      if (!response.ok) return;
      const next = (await response.json()) as MapStatus;
      setStatus((previous) =>
        previous.updatedAt === next.updatedAt && previous.state === next.state
          ? previous
          : next,
      );
      if (!showViewer && (next.mode === "live") !== live) router.refresh();
    } catch {
      // Quietly keep the last good snapshot; an offline status fetch is
      // not itself a problem to surface over the map.
    }
  }, 5_000);

  return (
    <div className="beacon-map-surface relative h-[calc(100dvh-3.5rem)] overflow-hidden bg-background md:h-[calc(100dvh-4rem)]">
      {showViewer ? (
        <VantageViewerInner
          key={`${manifestUrl}:${viewerRevision}`}
          manifestUrl={manifestUrl}
          live={live}
          livePlayers={livePlayers}
          view={defaultFlatView ? "top" : "orbit"}
          ambientLight={ambientLight}
          renderScale={defaultResolution}
          onLoad={() => setLoaded(true)}
          onError={(error) => setViewerError(error)}
          onTelemetry={setTelemetry}
        />
      ) : (
        <FirstRenderState
          worldName={worldName}
          live={live}
          error={viewerError}
          mapStatus={status}
          onRetry={manifestReady ? restartViewer : undefined}
        />
      )}

      {showViewer ? (
        <>
          <ViewerLoadingOverlay
            visible={!loaded}
            worldName={worldName ?? "world"}
            telemetry={telemetry}
          />
          {/* Width is coordinated with the viewer's own control rail through
              a shared custom property (see `.beacon-map-plate` in
              globals.css): the two are absolutely positioned in different
              React subtrees, so nothing but a common measurement keeps them
              from overlapping on a narrow screen. */}
          <div className="beacon-map-plate pointer-events-none absolute left-3 top-3 z-20 flex flex-col items-start gap-2 sm:left-4 sm:top-4">
            <WorldPlate
              worldName={worldName ?? "world"}
              live={live}
              status={status}
              telemetry={telemetry}
              loaded={loaded}
            />
            {status.state !== "ready" ? (
              <MapStatusBanner status={status} className="max-w-full" />
            ) : null}
            {desktopClients && live ? <DesktopLink /> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

// The one persistent HUD element over the streaming map: world identity on
// top, and (sm+) a hairline strip of the numbers that matter — status, who is
// out there, terrain flow, biomes, cave layers. Mobile keeps only the
// identity row (plus the two live counters as chips) so the terrain stays the
// hero; anything that needs attention arrives as the status banner the shell
// renders below this plate.
//
// The dimension is deliberately *not* repeated here: Vantage's own switcher
// names the one on screen, and saying it twice on a phone-width HUD costs
// more than it tells anyone.
function WorldPlate({
  worldName,
  live,
  status,
  telemetry,
  loaded,
}: {
  worldName: string;
  live: boolean;
  status: MapStatus;
  telemetry: VantageTelemetry | null;
  loaded: boolean;
}) {
  // Minute-level clock for "updated Nm ago"; the banner keeps its own
  // second-level tick for active render progress.
  const [now, setNow] = React.useState(() => Date.now());
  usePoll(() => setNow(Date.now()), 30_000);

  const stats = loaded ? (telemetry?.stats ?? null) : null;
  const incoming = stats !== null ? stats.loading : 0;
  const players = loaded ? (telemetry?.players ?? null) : null;
  const healthy = status.state === "ready";
  const statusText = healthy
    ? live
      ? "Streaming"
      : status.lastRenderedAt
        ? `Updated ${formatAgo(status.lastRenderedAt, now)}`
        : "Up to date"
    : STATE_SHORT[status.state];

  return (
    <div className="max-w-full overflow-hidden rounded-lg border border-border-strong bg-card/85 shadow-(--shadow-block-md) backdrop-blur-md">
      <div className="flex items-center gap-2 px-3 py-2">
        <MapPinned className="size-3.5 shrink-0 text-primary" aria-hidden />
        <span className="truncate font-display text-sm font-semibold text-foreground">
          {worldName}
        </span>
        {live ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-block border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-pixel text-2xs uppercase tracking-[0.14em] text-accent-foreground">
            <span
              aria-hidden
              className={cn(
                "size-1.5 rounded-block bg-primary",
                healthy && "animate-(--animate-pixel-pulse)",
              )}
            />
            Live
          </span>
        ) : null}
        {players !== null ? (
          <span
            aria-live="polite"
            className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs text-text-faint sm:hidden"
          >
            <Users className="size-3 shrink-0" aria-hidden />
            {players.total}
          </span>
        ) : null}
        {incoming > 0 ? (
          <span
            aria-live="polite"
            className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs text-text-faint sm:hidden"
          >
            <span
              aria-hidden
              className="size-1.5 animate-(--animate-pixel-pulse) rounded-block bg-primary"
            />
            {incoming} in
          </span>
        ) : null}
      </div>

      {/* The strip scrolls rather than clipping: a world with players, biomes
          and caves has more cells than a tablet-width plate can hold, and a
          silently cut-off number is worse than one you have to nudge to. */}
      <div className="hidden auto-cols-auto grid-flow-col gap-px overflow-x-auto border-t border-border-strong bg-border-strong [scrollbar-width:none] sm:grid">
        <PlateCell label="status">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-block",
              healthy
                ? "animate-(--animate-pixel-pulse) bg-primary"
                : "bg-warning",
            )}
          />
          {statusText}
        </PlateCell>
        {players !== null ? (
          <PlateCell label="players" ariaLive>
            <Users className="size-3 shrink-0 text-text-faint" aria-hidden />
            {/* `here` counts the people this dimension's map can actually
                place; the rest are listed but standing somewhere else. */}
            {players.total === 0
              ? "nobody out"
              : players.here === players.total
                ? `${players.total} on the map`
                : `${players.here} of ${players.total} here`}
          </PlateCell>
        ) : null}
        <PlateCell label="terrain" ariaLive>
          {incoming > 0
            ? `${incoming} incoming`
            : stats
              ? `${stats.loaded} tiles`
              : "—"}
        </PlateCell>
        {telemetry?.biomeCount ? (
          <PlateCell label="biomes">
            <Trees className="size-3 shrink-0 text-text-faint" aria-hidden />
            {telemetry.biomeCount}
          </PlateCell>
        ) : null}
        {telemetry?.hasCaves ? (
          <PlateCell label="caves">
            <Layers3 className="size-3 shrink-0 text-text-faint" aria-hidden />
            depth slice
          </PlateCell>
        ) : null}
      </div>
    </div>
  );
}

// The way into /map/connect, where a player picks up an address and a token
// for Vantage Desktop. It rides in the plate column rather than the control
// rail because it is about leaving this page, not about the map on it.
function DesktopLink() {
  return (
    <Link
      href="/map/connect"
      className="pointer-events-auto inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border-strong bg-card/85 px-2.5 py-1.5 font-mono text-2xs text-text-secondary shadow-(--shadow-block-md) backdrop-blur-md transition-colors hover:text-foreground"
    >
      <Monitor className="size-3 shrink-0 text-primary" aria-hidden />
      <span className="truncate">Open in Vantage Desktop</span>
    </Link>
  );
}

// Short, plate-sized words for non-ready states; the banner below the
// plate carries the full explanation and remedies.
const STATE_SHORT: Record<MapStatus["state"], string> = {
  disabled: "Paused",
  initializing: "Starting",
  rendering: "Rendering",
  ready: "Ready",
  "world-load-failed": "Attention",
  "missing-resources": "Attention",
  "binary-missing": "Attention",
  crashed: "Attention",
};

function PlateCell({
  label,
  ariaLive,
  children,
}: {
  label: string;
  ariaLive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      aria-live={ariaLive ? "polite" : undefined}
      className="flex min-w-0 flex-col gap-0.5 bg-card/85 px-3 py-1.5"
    >
      <span className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-fainter">
        {label}
      </span>
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-mono text-2xs text-text-secondary">
        {children}
      </span>
    </div>
  );
}

function FirstRenderState({
  worldName,
  live,
  error,
  mapStatus,
  onRetry,
}: {
  worldName: string | null;
  live: boolean;
  error: Error | null;
  mapStatus: MapStatus;
  onRetry?: () => void;
}) {
  return (
    <div className="map-awaiting-render absolute inset-0 grid place-items-center overflow-y-auto px-4 py-8 sm:px-6">
      <div className="relative z-10 w-full max-w-lg animate-(--animate-fade-in-scale) rounded-lg border border-border-strong bg-card p-5 shadow-(--shadow-window) sm:p-7">
        <div className="flex items-start gap-4">
          <span
            className={cn(
              "grid size-11 shrink-0 place-items-center rounded-block border shadow-(--shadow-block-sm)",
              error
                ? "border-destructive/45 bg-destructive/10 text-destructive"
                : "border-primary/40 bg-primary/10 text-primary",
            )}
          >
            {error ? (
              <AlertTriangle className="size-5" aria-hidden />
            ) : (
              <MapPinned className="size-5" aria-hidden />
            )}
          </span>
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
              <Sparkles className="size-3 text-primary" aria-hidden />
              Vantage world map
            </div>
            <h1 className="mt-1 font-display text-xl font-semibold text-foreground sm:text-2xl">
              {error
                ? "The map viewer hit a snag"
                : worldName
                  ? live
                    ? `Connecting to ${worldName}`
                    : `Building ${worldName}`
                  : "Waiting for a world"}
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              {error
                ? live
                  ? `Vantage couldn't open the live world stream (${error.message}). Retry the viewer or use the renderer status below to diagnose it.`
                  : `Vantage couldn't open the rendered world (${error.message}). The last good render is still safe; retry the viewer or use the renderer status below to diagnose it.`
                : worldName
                  ? live
                    ? "Beacon streams this world straight from the server — tiles bake as you look at them, and changes appear on the map moments after they're saved. The map opens as soon as the stream answers."
                    : "The first pass turns explored chunks into streamable 3D terrain. This screen will open the map automatically as soon as the manifest lands."
                  : "Beacon will start Vantage after Minecraft creates the active world on disk."}
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-3 gap-px overflow-hidden rounded-block border border-border-strong bg-border-strong">
          <RenderStage
            icon={Box}
            label={live ? "Scan world" : "Read chunks"}
            active={!error}
          />
          <RenderStage
            icon={Layers3}
            label={live ? "Open stream" : "Bake terrain"}
            active={!error}
          />
          <RenderStage
            icon={Trees}
            label={live ? "Explore live" : "Open map"}
            active={false}
          />
        </div>

        <div className="mt-4">
          <MapStatusBanner status={mapStatus} className="w-full" />
        </div>

        {onRetry ? (
          <div className="mt-4 flex justify-end">
            <Button type="button" variant="secondary" onClick={onRetry}>
              <RefreshCw /> Retry viewer
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function RenderStage({
  icon: Icon,
  label,
  active,
}: {
  icon: typeof Box;
  label: string;
  active: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1.5 bg-card px-2 py-3 text-center">
      <Icon
        className={cn(
          "size-4",
          active ? "text-primary" : "text-text-fainter",
        )}
        aria-hidden
      />
      <span className="max-w-full font-pixel text-2xs uppercase tracking-[0.12em] text-text-faint">
        {label}
      </span>
    </div>
  );
}

function ViewerLoadingOverlay({
  visible,
  worldName,
  telemetry,
}: {
  visible: boolean;
  worldName: string;
  telemetry: VantageTelemetry | null;
}) {
  const stats = telemetry?.stats;
  const detail = stats
    ? `${stats.loaded} terrain tile${stats.loaded === 1 ? "" : "s"} ready · ${stats.loading} streaming`
    : telemetry?.status === "loading"
      ? "Reading the manifest and texture atlas"
      : "Starting the WebGL terrain viewer";

  return (
    <div
      aria-hidden={!visible}
      aria-live={visible ? "polite" : "off"}
      className={cn(
        "map-viewer-loading pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-background px-6",
        "transition-opacity duration-(--duration-slower) ease-(--ease-emphasized)",
        visible ? "opacity-100" : "opacity-0",
      )}
    >
      <div className="flex max-w-sm flex-col items-center text-center">
        <div className="grid grid-cols-3 gap-1" aria-hidden>
          {Array.from({ length: 9 }, (_, index) => (
            <span
              key={index}
              className={cn(
                "size-3 rounded-block border border-primary/25 shadow-(--shadow-bevel)",
                index === 4 || index === 5 || index === 7
                  ? "animate-(--animate-pixel-pulse) bg-primary"
                  : "bg-primary/15",
              )}
            />
          ))}
        </div>
        <h2 className="mt-5 font-display text-lg font-semibold text-foreground">
          Opening {worldName}
        </h2>
        <p className="mt-1 font-mono text-2xs text-text-faint">{detail}</p>
        <div className="mt-4 h-1.5 w-48 overflow-hidden rounded-block border border-border-strong bg-muted shadow-(--shadow-field)">
          <span className="block h-full w-1/3 animate-(--animate-pixel-shimmer) bg-primary shadow-(--shadow-block-glow)" />
        </div>
      </div>
    </div>
  );
}

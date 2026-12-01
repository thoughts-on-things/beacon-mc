"use client";

// The client-only half of the Vantage map: statically imports the
// three.js-backed viewer package so vantage-map-shell can load it with
// `next/dynamic({ ssr: false })` — the engine touches WebGL/window at
// mount and must never render on the server.

import * as React from "react";

import {
  BiomeLayer,
  DepthSlider,
  DimensionPicker,
  LightPanel,
  MapNav,
  PlayerList,
  Reticle,
  SettingsPanel,
  VantageViewer,
  injectStyles,
  useVantage,
  type PlayerOptions,
} from "@thoughts-on-things/vantage-mc/react";
import {
  worldFromHttp,
  type WorldSource,
} from "@thoughts-on-things/vantage-mc/core";

type VantageTheme = React.CSSProperties & Record<`--vtg-${string}`, string>;

// Keep upstream's controls visually at home inside Beacon without forking its
// stylesheet. These are public package variables and resolve to our shared
// Overworld tokens at runtime.
const vantageTheme: VantageTheme = {
  "--vtg-accent": "var(--color-primary)",
  "--vtg-text": "var(--color-foreground)",
  "--vtg-muted": "var(--color-text-muted)",
  "--vtg-dim": "var(--color-text-faint)",
  "--vtg-line": "color-mix(in srgb, var(--color-border-strong) 55%, transparent)",
  "--vtg-sans": "var(--font-sans)",
  "--vtg-mono": "var(--font-mono)",
};

// Beacon serves the roster from its own origin, through the same
// session-gated transport as the terrain. No skin service is resolved: asking
// a public one for a face would tell it both who is on the server and who is
// watching the map, from the viewer's own IP — Vantage draws a procedural
// skin derived from the player's uuid instead.
const PLAYERS_ON: PlayerOptions = { enabled: true, names: true };
const PLAYERS_OFF: PlayerOptions = { enabled: false };

// The transport for a live world. Only the requests Vantage makes
// conditional itself — the manifest poll, which carries its own
// If-None-Match — have to skip the HTTP cache: Chromium treats a 304 as a
// network error when the cache has no entry to revalidate against, which is
// exactly the state a hand-rolled conditional fetch leaves it in. Tiles are
// unconditional fetches of `private, no-cache` responses with a revision
// ETag, so leaving them on the default cache mode is what turns a reload of
// explored terrain into a page of 304s instead of megabytes of geometry.
const liveFetch = (input: string, init?: RequestInit): Promise<Response> =>
  new Headers(init?.headers).has("if-none-match")
    ? fetch(input, { ...init, cache: "no-store" })
    : fetch(input, init);

export type VantageTelemetry = {
  status: "idle" | "loading" | "ready" | "error";
  stats: {
    loaded: number;
    loading: number;
    total: number;
    lowres: number;
    triangleCount: number;
    bytes: number;
  } | null;
  biomeCount: number;
  hasCaves: boolean;
  // The dimension on screen, and how many the world offers. Null/1 for a
  // render that predates the world index, which is always the overworld.
  dimension: { slug: string; label: string; kind: string } | null;
  dimensionCount: number;
  // People the roster places on *this* dimension's map, and everyone it
  // lists (including players elsewhere). Null until a roster arrives, and
  // for worlds that serve none at all.
  players: { here: number; total: number } | null;
};

export default function VantageViewerInner({
  manifestUrl,
  live = false,
  controls = true,
  livePlayers = false,
  urlState = controls,
  view = "orbit",
  ambientLight,
  renderScale,
  onLoad,
  onError,
  onTelemetry,
}: {
  manifestUrl: string;
  // Live worlds poll a dynamic manifest with If-None-Match. Chromium can't
  // route an externally-conditional fetch through its HTTP cache (a 304
  // aborts when the cache lacks the entry), so those polls bypass it; every
  // other live request — tiles, the atlas — keeps the browser cache. See
  // liveFetch: tiles carry a revision ETag, and letting the cache revalidate
  // them is what makes a reload cheap instead of a full re-download.
  live?: boolean;
  // Mount the full control cluster (nav, dimension switcher, biome legend,
  // quality + lighting panels, reticle). Off for ambient surfaces like the
  // home hero, where the map is a backdrop rather than a tool.
  controls?: boolean;
  // Draw the people who are online and mount the roster panel. Only /map
  // asks for this: an ambient surface would poll the roster for a panel it
  // never shows, and a live location feed belongs on the surface that is
  // about the world, not behind a welcome card.
  livePlayers?: boolean;
  // Full maps get shareable camera hashes; ambient/home surfaces must not
  // mutate the page URL while their background camera moves.
  urlState?: boolean;
  view?: "orbit" | "top";
  ambientLight?: number;
  renderScale?: number;
  onLoad?: () => void;
  onError?: (error: Error) => void;
  onTelemetry?: (telemetry: VantageTelemetry) => void;
}) {
  // The package's overlay styles are injected once per document; calling in
  // an effect keeps it out of the RSC/server path entirely.
  React.useEffect(() => {
    injectStyles();
  }, []);

  // Only read when `live` is set; a stale source from a prior live mount is
  // simply ignored once the component renders a batch world. `onError` rides
  // in a ref so a new callback identity never restarts the world stream.
  const [liveWorld, setLiveWorld] = React.useState<WorldSource | null>(null);
  const onErrorRef = React.useRef(onError);
  React.useEffect(() => {
    onErrorRef.current = onError;
  });
  React.useEffect(() => {
    if (!live) return;
    let cancelled = false;
    worldFromHttp(manifestUrl, { fetch: liveFetch }).then(
      (source) => {
        if (!cancelled) setLiveWorld(source);
      },
      (error: unknown) => {
        if (!cancelled) {
          onErrorRef.current?.(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [live, manifestUrl]);

  // A phone has both top corners spoken for, so the rail's panels open
  // collapsed there: the roster reads as one tappable "players · 3 on" chip
  // instead of covering the terrain it is describing. Measured once at
  // mount — this component only ever renders client-side (`ssr: false`), and
  // a viewport change afterwards must not fold a panel the reader opened.
  const [compact] = React.useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 639px)").matches,
  );

  if (live && liveWorld === null) return null;

  return (
    <VantageViewer
      world={live ? (liveWorld ?? undefined) : manifestUrl}
      urlState={urlState}
      view={view}
      // Only an operator who actually raised the floor overrides Vantage's
      // per-dimension atmosphere. Left at zero, each dimension keeps its own
      // lighting defaults — which is what stops the Nether, whose real
      // ambient light is near nothing, from rendering as a black plate.
      light={ambientLight ? { ambient: ambientLight } : undefined}
      display={renderScale === undefined ? undefined : { renderScale }}
      players={livePlayers ? PLAYERS_ON : PLAYERS_OFF}
      className="beacon-vantage absolute inset-0"
      style={vantageTheme}
      onLoad={onLoad}
      onError={onError}
      // The shell owns the loading/error surfaces (LoaderOverlay + status
      // banner); keep the package's own fallbacks empty.
      loading={null}
      errorFallback={() => null}
    >
      <ViewerTelemetryBridge
        onTelemetry={onTelemetry}
        syncSliceUrl={urlState}
      />
      {controls ? (
        <>
          <Reticle />
          {/* Self-hides on a world with one dimension, so it costs nothing on
              an overworld-only map or a pre-0.11 render. Placement is
              Beacon's: globals.css moves the row into the bottom stack above
              the navigation cluster, because the top of this surface belongs
              to the world plate and the control rail. */}
          <DimensionPicker />
          {/* One rail owns every corner panel. Upstream pins each of them to
              the same top-right corner independently; stacking them in a
              flex column is what keeps the roster, the legend and the two
              settings panels from sitting on top of each other. */}
          <div className="beacon-map-rail">
            {livePlayers ? (
              <PlayerList defaultCollapsed={compact} style={RAIL_PANEL} />
            ) : null}
            <BiomeLayer legend hover defaultCollapsed />
            <LightPanel />
            <SettingsPanel />
          </div>
          <DepthSlider className="beacon-vantage-depth" />
          <MapNav
            compass
            tilt
            fly
            zoom
            home
            coords
            caves
            screenshot
            fullscreen
            className="beacon-vantage-nav"
          />
        </>
      ) : null}
    </VantageViewer>
  );
}

// PlayerList is the one panel that positions itself through `style` rather
// than a class, so its pins have to be cleared here for the rail to lay it
// out with the others.
const RAIL_PANEL: React.CSSProperties = {
  top: "auto",
  left: "auto",
  right: "auto",
  width: "auto",
};

function ViewerTelemetryBridge({
  onTelemetry,
  syncSliceUrl,
}: {
  onTelemetry?: (telemetry: VantageTelemetry) => void;
  syncSliceUrl: boolean;
}) {
  const { viewer, status, biomes, dimension, dimensions } = useVantage();
  const statsRef = React.useRef<VantageTelemetry["stats"]>(null);
  const playersRef = React.useRef<VantageTelemetry["players"]>(null);

  const describeDimension = React.useCallback(
    () =>
      dimension
        ? { slug: dimension.slug, label: dimension.label, kind: dimension.kind }
        : null,
    [dimension],
  );

  React.useEffect(() => {
    onTelemetry?.({
      status,
      stats: statsRef.current,
      biomeCount: biomes.length,
      hasCaves: viewer?.hasCaves ?? false,
      dimension: describeDimension(),
      dimensionCount: dimensions.length,
      players: playersRef.current,
    });
  }, [
    biomes.length,
    describeDimension,
    dimensions.length,
    onTelemetry,
    status,
    viewer,
  ]);

  React.useEffect(() => {
    if (!viewer) return;
    const emit = () =>
      onTelemetry?.({
        status: "ready",
        stats: statsRef.current,
        biomeCount: viewer.biomes.length,
        hasCaves: viewer.hasCaves,
        dimension: describeDimension(),
        dimensionCount: viewer.dimensions.length,
        players: playersRef.current,
      });
    const offs = [
      viewer.on("stats", (stats) => {
        statsRef.current = stats;
        emit();
      }),
      viewer.on("players", (event) => {
        // `available` is false for a world that serves no roster at all —
        // distinct from "a roster that is currently empty", which is what a
        // quiet server looks like and still deserves a readout.
        playersRef.current = event.available
          ? {
              here: event.players.filter((player) => player.visible).length,
              total: event.players.length,
            }
          : null;
        emit();
      }),
      // A dimension switch reloads the world: the old roster and tile counts
      // describe somewhere else now.
      viewer.on("load", () => {
        statsRef.current = null;
        playersRef.current = null;
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [describeDimension, onTelemetry, viewer]);

  // Vantage 0.4 queues its own slice hash write, but a slice-only interaction
  // can be lost until the camera moves. Mirror the public view hash after the
  // slice settles so cave depths are immediately shareable. Ambient viewers
  // opt out through urlState and never touch the page URL.
  React.useEffect(() => {
    if (!viewer || !syncSliceUrl) return;
    let timer: number | null = null;
    const unsubscribe = viewer.on("slice", () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        window.history.replaceState(null, "", viewer.getViewHash());
      }, 300);
    });
    return () => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [syncSliceUrl, viewer]);

  return null;
}

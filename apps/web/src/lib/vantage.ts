import "server-only";
import { existsSync } from "node:fs";
import { join } from "node:path";

// Where the Vantage generator writes its output — the `vantage/<world>/`
// subtree of the shared map-output volume. Host-side previews can override it.
function outputDir(): string {
  if (process.env.MAP_OUTPUT_DIR) return process.env.MAP_OUTPUT_DIR;
  return "/map-output";
}

export type VantageWorld = {
  worldName: string;
  // Viewer-facing entry point, served (session-gated) by the
  // /map-app/[...path] route. Since Vantage 0.11.0 this is the `world.json`
  // index whenever there is one: the viewer opens the dimension it names
  // (honouring a slug in the URL hash) and offers the rest in its switcher.
  // A pre-0.11.0 render has no index, so it falls back to the manifest and
  // the map is simply the overworld, as it always was.
  manifestUrl: string;
  // Whether the generator has completed at least one pass (an index or a
  // manifest exists). The viewer only mounts once this is true; before that
  // the /map page shows the status banner over an empty canvas.
  rendered: boolean;
  // Whether the world streams from the live sidecars (dynamic, continuously
  // revised) rather than batch render output. The viewer client needs
  // cache-bypassing fetches for live worlds.
  live: boolean;
};

// Resolves the Vantage world to display. `worldName` comes from
// map.status mapIds (the supervisor publishes the active world there
// for Vantage). Null when the renderer hasn't been configured with a world.
export function getVantageWorld(worldName: string | undefined): VantageWorld | null {
  if (!worldName) return null;
  const root = join(outputDir(), "vantage", worldName);
  const base = `/map-app/vantage/${encodeURIComponent(worldName)}`;
  const indexed = existsSync(join(root, "world.json"));
  return {
    worldName,
    manifestUrl: `${base}/${indexed ? "world.json" : "manifest.json"}`,
    rendered: indexed || existsSync(join(root, "manifest.json")),
    live: false,
  };
}

// Live-mode resolver: the world streams from the `vantage server` sidecars
// through the session-gated /map-app/live proxy rather than from files on the
// shared volume. The index is always the entry point there — admin-rpc
// synthesizes one whatever the dimension count, so a single-dimension map
// takes the same path and simply shows no switcher. `liveReady` mirrors the
// sidecar's health (map.status state); until then the shell probes the URL
// and mounts the viewer on the first 200.
export function getLiveVantageWorld(
  worldName: string | undefined,
  liveReady: boolean,
): VantageWorld | null {
  if (!worldName) return null;
  return {
    worldName,
    manifestUrl: `/map-app/live/${encodeURIComponent(worldName)}/world.json`,
    rendered: liveReady,
    live: true,
  };
}

// Picks the right resolver for a map.status snapshot. Live worlds stream
// through the sidecar proxy; scheduled worlds read the batch output.
export function getVantageWorldForStatus(status: {
  mode: "live" | "scheduled";
  state: string;
  mapIds: string[];
}): VantageWorld | null {
  const worldName = status.mapIds[0];
  if (status.mode === "live") {
    return getLiveVantageWorld(
      worldName,
      status.state === "ready" || status.state === "rendering",
    );
  }
  return getVantageWorld(worldName);
}

// In-memory state of the embedded Vantage CLI. Owned by the supervisor /
// render scheduler (writers) and read by the `map.status` verb
// (readers). Drives the degradation banner on the /map UI.
//
// State machine:
//
//   disabled            -- supervisor explicitly off (admin toggle, or
//                          there's no MC world to render yet)
//        │
//        ▼
//   rendering ◄──────────────┐
//        │                   │ (scheduler tick finds changed regions)
//        ▼                   │
//   ready ──────────────────┘
//        │
//        ▼  (a render pass fails)
//   missing-resources / world-load-failed / crashed
//
// State is driven by the render scheduler's lifecycle (rendering while a
// pass runs, ready between passes) plus each pass's exit code and any
// failure line it scraped. `classifyLogLine` only feeds the *failure*
// classification of a single pass — it no longer drives the steady
// state, since we run one-shot passes rather than a persistent watcher.

import type { MapMode } from "@beacon/shared/map-config-service";

import { defineVerb } from "../verbs/registry.js";

const MAP_STATES = [
  "disabled",
  "initializing",
  "rendering",
  "ready",
  "world-load-failed",
  "missing-resources",
  "binary-missing",
  "crashed",
] as const;
export type MapState = (typeof MAP_STATES)[number];

export type MapStatus = {
  // High-level renderer lifecycle state; drives the /map status surfaces.
  state: MapState;
  // The serving mode the supervisor actually applied: "live" while the
  // continuous sidecar streams the world, "scheduled" for batch passes
  // (including the automatic fallback for pre-0.7.0 binaries).
  mode: MapMode;
  version: string;
  lastExitCode: number | null;
  mapIds: string[];
  lastMessage: string;
  updatedAt: number;
  // Current Vantage render task progress, parsed from Vantage CLI's own
  // periodic status line. Null until Vantage emits that line for this pass.
  renderProgress: MapRenderProgress | null;
  // Epoch ms of the last successful render pass, or null if none has
  // completed since boot. Lets the UI show "updated N min ago".
  lastRenderedAt: number | null;
  // Epoch ms of the currently running render pass, or null when idle.
  renderStartedAt: number | null;
  // Duration of the most recent successful render pass.
  lastRenderDurationMs: number | null;
};

export type MapRenderProgress = {
  task: string;
  percent: number;
  eta: string | null;
  updatedAt: number;
};

// Process-wide singleton. admin-rpc is single-instance; there's only
// ever one Vantage CLI subprocess at a time.
const current: MapStatus = {
  state: "disabled",
  mode: "scheduled",
  version: "",
  lastExitCode: null,
  mapIds: [],
  lastMessage: "",
  updatedAt: Date.now(),
  renderProgress: null,
  lastRenderedAt: null,
  renderStartedAt: null,
  lastRenderDurationMs: null,
};

export function getMapStatusSnapshot(): MapStatus {
  return { ...current, mapIds: [...current.mapIds] };
}

export function setMapVersion(version: string): void {
  current.version = version;
  current.updatedAt = Date.now();
}

export function setMapMode(mode: MapMode): void {
  current.mode = mode;
  current.updatedAt = Date.now();
}

export function setMapMapIds(ids: readonly string[]): void {
  current.mapIds = [...ids];
  current.updatedAt = Date.now();
}

export function setMapLastRendered(ts: number, durationMs: number): void {
  current.lastRenderedAt = ts;
  current.lastRenderDurationMs = durationMs;
  current.updatedAt = ts;
}

export function setMapRenderStarted(ts: number, message: string): void {
  current.state = "rendering";
  current.lastMessage = message;
  current.renderStartedAt = ts;
  current.renderProgress = null;
  current.updatedAt = ts;
}

export function setMapRenderProgress(
  progress: Omit<MapRenderProgress, "updatedAt">,
): void {
  const ts = Date.now();
  current.renderProgress = { ...progress, updatedAt: ts };
  current.updatedAt = ts;
}

export function setMapState(
  state: MapState,
  message: string,
  exitCode?: number | null,
): void {
  current.state = state;
  current.lastMessage = message;
  if (state !== "rendering") {
    current.renderStartedAt = null;
    current.renderProgress = null;
  }
  if (exitCode !== undefined) current.lastExitCode = exitCode;
  current.updatedAt = Date.now();
}

export const status = defineVerb("map.status", async () => {
  return getMapStatusSnapshot();
});

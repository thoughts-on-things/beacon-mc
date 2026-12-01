// Admin verbs for the embedded map renderer. Reads/writes the managed
// config in sqlite and tells the supervisor to bounce the renderer so the
// change takes effect within seconds.

import {
  getMapConfig,
  setMapConfig,
  type MapConfig,
} from "@beacon/shared/map-config-service";
import { defineVerb } from "./registry.js";
import { applyMapConfig, getLiveMapAccess } from "../lib/map-supervisor.js";
import { getMapStatusSnapshot } from "../lib/map-status.js";
import { resolveVantageVersion } from "../lib/vantage-paths.js";

export const getConfig = defineVerb("map.getConfig", async (_args, ctx) => {
  return configView(getMapConfig(ctx.db));
});

export const applyConfig = defineVerb(
  "map.applyConfig",
  async (args, ctx) => {
    // Persist first, then ask the supervisor to apply. Both setters clamp;
    // the stored values are authoritative.
    const stored = setMapConfig(ctx.db, args);
    const { reloaded } = await applyMapConfig(ctx.db);
    return { ...configView(stored), reloaded };
  },
);

function configView(config: MapConfig) {
  return {
    ...config,
    vantageVersion: resolveVantageVersion(config.vantageVersion),
    vantageInstalledVersion: getMapStatusSnapshot().version,
    vantageCustomBinary: Boolean(process.env.VANTAGE_BIN?.trim()),
  };
}

// Sidecar connection material for web's session-gated live-map proxy.
// The bearer stays between admin-rpc and the web server process; web
// validates the player's session, strips any client Authorization, and
// attaches this credential on the private hop.
export const liveAccess = defineVerb("map.liveAccess", async () => {
  return getLiveMapAccess();
});

// `map.status` is exported by the supervisor module once it owns
// the runtime state of the embedded CLI.
export { status } from "../lib/map-status.js";

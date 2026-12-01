import "server-only";

import { requireEnv } from "@beacon/shared/util";

import { rpc } from "@/lib/rpc";

// Connection material for the live-map proxy: one entry per dimension the map
// is streaming, each with the port its `vantage server` sidecar listens on
// inside the admin-rpc container and the internal bearer web attaches after
// validating a player session. Protocol v1 serves one dimension per process,
// so this list is also the set of dimensions the viewer may switch between.
// Cached briefly — the credentials are stable for a sidecar's lifetime, and
// the /map viewer polls tiles far more often than the supervisor bounces one.
export type LiveMapDimension = {
  slug: string;
  id: string;
  label: string;
  kind: "overworld" | "nether" | "end";
  port: number;
  token: string;
};

export type LiveMapAccess = {
  enabled: boolean;
  worldId: string;
  dimensions: LiveMapDimension[];
};

const ACCESS_TTL_MS = 30_000;
// Refreshes are timeboxed so a slow admin-rpc can never stall tile
// serving: the sidecar is a separate process and may be perfectly healthy
// while the RPC tier struggles.
const REFRESH_TIMEOUT_MS = 5_000;

let cached: { access: LiveMapAccess; fetchedAt: number } | null = null;
// Single-flight: at TTL expiry every in-flight tile request would
// otherwise fire its own RPC call.
let inflight: Promise<LiveMapAccess> | null = null;

export async function getLiveMapAccess(
  actingUserId: string,
  opts?: { fresh?: boolean },
): Promise<LiveMapAccess> {
  const stale = cached;
  if (
    !opts?.fresh &&
    stale &&
    Date.now() - stale.fetchedAt < ACCESS_TTL_MS
  ) {
    return stale.access;
  }

  const flight = inflight ?? startRefresh(actingUserId);

  try {
    const access = await withTimeout(flight, REFRESH_TIMEOUT_MS);
    cached = { access, fetchedAt: Date.now() };
    return access;
  } catch (error) {
    // On timeout, drop the shared flight so the next caller starts a new
    // attempt instead of queueing behind a wedged connection forever.
    if (inflight === flight) inflight = null;
    // A `fresh` caller has just seen the sidecar reject the cached bearer,
    // so serving it again is pointless — the failure propagates to a 503.
    // A routine TTL refresh keeps serving the stale credential instead:
    // it stays valid for the sidecar's lifetime, and if it truly rotated
    // the sidecar's 401 sends the caller back here with `fresh` set.
    if (!opts?.fresh && stale) return stale.access;
    throw error;
  }
}

function startRefresh(actingUserId: string): Promise<LiveMapAccess> {
  const flight = rpc.call(
    "map.liveAccess",
    {},
    { userId: actingUserId, requestId: crypto.randomUUID() },
  );
  inflight = flight;
  // Observe settlement on a separate branch: it clears the single-flight
  // slot and keeps a late rejection from surfacing as an unhandled
  // rejection after every awaiting caller has already timed out.
  const settle = () => {
    if (inflight === flight) inflight = null;
  };
  flight.then(settle, settle);
  return flight;
}

// The sidecars share the admin-rpc container, so a sidecar's base URL is
// ADMIN_RPC_URL with its port swapped in.
export function liveMapUpstreamBase(port: number): URL {
  const base = new URL(requireEnv("ADMIN_RPC_URL"));
  base.port = String(port);
  base.pathname = "/";
  base.search = "";
  base.hash = "";
  return base;
}

export function liveMapArtifactUrl(
  dimension: LiveMapDimension,
  worldId: string,
  artifact: string,
): URL {
  return new URL(
    `v1/worlds/${encodeURIComponent(worldId)}/${artifact}`,
    liveMapUpstreamBase(dimension.port),
  );
}

// The world index (`world.json`) spans every dimension's sidecar, so
// admin-rpc — the only tier that holds all of them — builds it, and both the
// session-gated map and the public Atlas map read the same document. The
// hot artifacts still go straight to their sidecar; only this one, fetched
// once per viewer load, takes the extra hop.
export function vantageIndexUrl(): URL {
  return new URL(
    "server/vantage/world.json",
    `${requireEnv("ADMIN_RPC_URL").replace(/\/+$/, "")}/`,
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`live-map access refresh timed out after ${ms}ms`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

import "server-only";

// The one hop from web to a `vantage server` sidecar.
//
// Two surfaces reach the sidecars — the session-gated `/map-app/live/…` proxy
// the browser viewer uses, and the protocol-v1 endpoint Vantage Desktop
// connects to — and both must cross this boundary the same way, because the
// boundary is the security property. Vantage's host-integration guide asks a
// host for exactly this shape: validate the player yourself, never forward a
// client-supplied `Authorization`, attach the internal bearer on the private
// hop, and pass `If-None-Match`/`ETag` through both ways so an idle poll costs
// a bodyless 304 instead of a tile.
//
// Callers own *who may ask* and *what may be asked for*. This module owns the
// hop itself, so there is one place where the internal bearer is attached and
// one place where a sidecar's response is translated for a public caller.

import {
  getLiveMapAccess,
  liveMapArtifactUrl,
  type LiveMapAccess,
  type LiveMapDimension,
} from "@/lib/live-map";

// A cold geometry tile can legitimately spend longer than a minute baking on a
// single-slot small host. Aborting it early does not cancel Vantage's shared
// bake; it only makes the viewer discard the eventual result and request it
// again, which is exactly the reset/blank-tile behavior we want to avoid. The
// texture atlas gets the same allowance: the sidecar serializes it under the
// atlas builder's lock, which a running bake holds, and a viewer without an
// atlas has no map at all. Only the small polled documents — the manifest and
// the dimension index — fail fast enough for the viewer to retry.
const METADATA_FETCH_TIMEOUT_MS = 15_000;
const TILE_FETCH_TIMEOUT_MS = 3 * 60_000;

export function liveOffline(): Response {
  return new Response("live map unavailable", {
    status: 503,
    headers: { "cache-control": "no-store" },
  });
}

// Fetch one artifact from the sidecar streaming `slug`, and translate the
// answer for a public caller.
//
// The access snapshot is cached for 30s, so a sidecar that restarted in that
// window answers 401/403 against the bearer we hold; that is the one case
// worth a single refresh-and-retry, because the alternative is a viewer
// erroring out for up to half a minute over a credential that already rotated.
export async function proxyLiveArtifact(opts: {
  request: Request;
  actingUserId: string;
  slug: string;
  artifact: string;
}): Promise<Response> {
  let access: LiveMapAccess;
  try {
    access = await getLiveMapAccess(opts.actingUserId);
  } catch {
    return liveOffline();
  }
  if (!access.enabled) return liveOffline();
  if (!dimensionFor(access, opts.slug)) return notFound();

  let upstream: Response | null;
  try {
    upstream = await forward(access, opts);
    if (upstream && (upstream.status === 401 || upstream.status === 403)) {
      const fresh = await getLiveMapAccess(opts.actingUserId, { fresh: true });
      if (!fresh.enabled) return liveOffline();
      upstream = await forward(fresh, opts);
    }
  } catch {
    return liveOffline();
  }
  if (!upstream) return liveOffline();

  // `private, no-cache` (not the sidecar's `no-store`): the browser must be
  // allowed to keep a revalidatable copy, because a hand-rolled conditional
  // fetch that gets a 304 with no stored entry is a network error in Chromium.
  // `private` keeps shared caches out — which matters most for the roster, a
  // live location feed for real people that no intermediary may ever hold.
  const headers = new Headers({ "cache-control": "private, no-cache" });
  for (const name of ["content-type", "etag"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (upstream.status === 304) {
    return new Response(null, { status: 304, headers });
  }
  if (!upstream.ok) {
    return new Response(
      upstream.status === 404 ? "not found" : "live map unavailable",
      { status: upstream.status === 404 ? 404 : 503, headers },
    );
  }
  return new Response(upstream.body, { status: 200, headers });
}

function dimensionFor(
  access: LiveMapAccess,
  slug: string,
): LiveMapDimension | undefined {
  return access.dimensions.find((candidate) => candidate.slug === slug);
}

async function forward(
  access: LiveMapAccess,
  opts: { request: Request; slug: string; artifact: string },
): Promise<Response | null> {
  const target = dimensionFor(access, opts.slug);
  if (!target) return null;
  // Built here rather than copied from the caller's request: the internal
  // bearer is the only credential that crosses, and a client-supplied
  // `Authorization` must never reach a sidecar.
  const headers = new Headers({ authorization: `Bearer ${target.token}` });
  const revalidator = opts.request.headers.get("if-none-match");
  if (revalidator) headers.set("if-none-match", revalidator);
  return fetch(liveMapArtifactUrl(target, access.worldId, opts.artifact), {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutForArtifact(opts.artifact)),
  });
}

function timeoutForArtifact(artifact: string): number {
  return artifact.startsWith("tiles/") || artifact === "terrain.vtexarr"
    ? TILE_FETCH_TIMEOUT_MS
    : METADATA_FETCH_TIMEOUT_MS;
}

function notFound(): Response {
  return new Response("not found", {
    status: 404,
    headers: { "cache-control": "no-store" },
  });
}

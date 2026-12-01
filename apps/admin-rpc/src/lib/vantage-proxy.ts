// Narrow internal proxy from web to the Vantage protocol-v1 data plane.
// admin-rpc owns the sidecar bearers; callers authenticated with
// ADMIN_RPC_TOKEN can ask only for manifest-owned read artifacts, never
// arbitrary paths or sidecar discovery/control endpoints.
//
// This is the *federated* path — the one the public Atlas map reads through.
// It deliberately serves terrain only: `players.json` is not an artifact here,
// because a live player map is a live location feed for real people and the
// Atlas listing is public. Beacon's own session-gated /map-app/live proxy is
// the only place the roster is served.

import { mapDimensionBySlug } from "@beacon/shared/map-dimensions";

import type { LiveMapAccess, LiveMapDimension } from "./map-supervisor.js";
import { getLiveMapAccess } from "./map-supervisor.js";

// Terrain artifacts, optionally under a dimension slug. Vantage 0.11.0 keeps
// the overworld at the root and each other dimension in its own directory, so
// `the_nether/tiles/t.0.0.vtile` is the same artifact one level down.
// `world.json` is the exception: it spans the dimensions, so it is built here
// rather than fetched from any one sidecar.
const ARTIFACT =
  /^(?:(the_nether|the_end)\/)?(world\.json|manifest\.json|terrain\.vtexarr|tiles\/t\.-?\d+\.-?\d+\.vtile|tiles\/l\d+\.-?\d+\.-?\d+\.vlr)$/;
// A cold tile bakes on demand and the texture atlas serializes under the
// bake lock, so both need well over a minute of headroom on a small host.
// Only the small polled documents fail fast enough for the viewer to retry.
const METADATA_FETCH_TIMEOUT_MS = 15_000;
const TILE_FETCH_TIMEOUT_MS = 3 * 60_000;

function timeoutForArtifact(artifact: string): number {
  return artifact.startsWith("tiles/") || artifact === "terrain.vtexarr"
    ? TILE_FETCH_TIMEOUT_MS
    : METADATA_FETCH_TIMEOUT_MS;
}

export function isVantageArtifact(path: string): boolean {
  const match = ARTIFACT.exec(path);
  // The index lives at the render root, like the overworld's own manifest.
  return match !== null && !(match[1] && match[2] === "world.json");
}

export async function proxyVantageArtifact(
  request: Request,
  artifact: string,
  access: LiveMapAccess = getLiveMapAccess(),
): Promise<Response> {
  if (!isVantageArtifact(artifact)) {
    return new Response("not found", { status: 404 });
  }
  if (!access.enabled) return unavailable();
  const match = ARTIFACT.exec(artifact)!;

  if (match[2] === "world.json") {
    return new Response(await worldIndexDocument(access), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        // The set of dimensions changes only when the supervisor restarts,
        // but a client holding a cached copy across one would keep offering
        // a tab whose sidecar is gone.
        "cache-control": "private, no-store",
      },
    });
  }

  // No prefix means the overworld, which is where a pre-0.11.0 render and a
  // single-dimension map both live.
  const slug = match[1] ?? "overworld";
  const dimension = access.dimensions.find(
    (candidate) => candidate.slug === slug,
  );
  // A dimension the map isn't serving (or whose sidecar hasn't come up) is a
  // miss, not an error: the world index never advertised it.
  if (!dimension || !mapDimensionBySlug(slug)) {
    return new Response("not found", { status: 404 });
  }

  return forward(request, dimension, match[2]!, access.worldId);
}

// --- The world index ---------------------------------------------------
// A batch render writes `world.json` beside its dimensions. A live map has no
// such file, because each dimension is its own process that knows only about
// itself — so admin-rpc, the tier that owns all of them, writes it. Emitting
// the exact paths `vantage render` produces is what lets the viewer's
// dimension switcher work identically against both serving modes.

type WorldIndexEntry = {
  id: string;
  slug: string;
  label: string;
  kind: string;
  manifest: string;
  tiles: number;
};

// The tile count is what decides whether the viewer offers a dimension or
// greys it out as "nothing generated yet" — a real distinction on a server
// where nobody has been to the End, and the reason this is worth reading a
// manifest rather than asserting a placeholder. Memoised briefly, so
// reloading the map (or a second viewer opening it) doesn't re-read them.
const TILE_COUNT_TTL_MS = 30_000;
const TILE_COUNT_TIMEOUT_MS = 5_000;
const tileCounts = new Map<string, { count: number; fetchedAt: number }>();

export async function worldIndexDocument(
  access: LiveMapAccess,
): Promise<string> {
  const dimensions: WorldIndexEntry[] = await Promise.all(
    access.dimensions.map(async (dimension) => ({
      id: dimension.id,
      // A `world.json` entry needs a non-empty slug even for the overworld,
      // whose artifacts stay unprefixed. Vantage's own writer does the same.
      slug: dimension.slug,
      label: dimension.label,
      kind: dimension.kind,
      manifest:
        dimension.kind === "overworld"
          ? "manifest.json"
          : `${dimension.slug}/manifest.json`,
      tiles: await countTiles(access.worldId, dimension),
    })),
  );
  return `${JSON.stringify({ format: 1, dimensions })}\n`;
}

async function countTiles(
  worldId: string,
  dimension: LiveMapDimension,
): Promise<number> {
  const key = `${dimension.slug}:${dimension.port}:${dimension.token}`;
  const cached = tileCounts.get(key);
  if (cached && Date.now() - cached.fetchedAt < TILE_COUNT_TTL_MS) {
    return cached.count;
  }
  try {
    const response = await fetch(
      new URL(
        `http://127.0.0.1:${dimension.port}/v1/worlds/${encodeURIComponent(worldId)}/manifest.json`,
      ),
      {
        headers: { authorization: `Bearer ${dimension.token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(TILE_COUNT_TIMEOUT_MS),
      },
    );
    if (!response.ok) return 1;
    const manifest = (await response.json()) as { tiles?: unknown };
    const count = Array.isArray(manifest.tiles) ? manifest.tiles.length : 1;
    tileCounts.set(key, { count, fetchedAt: Date.now() });
    return count;
  } catch {
    // A sidecar mid-scan (or simply slow) is no reason to hide a dimension.
    // 1 reads as "has terrain, count unknown", which keeps the tab usable;
    // the next load gets the real number.
    return 1;
  }
}

async function forward(
  request: Request,
  dimension: LiveMapDimension,
  artifact: string,
  worldId: string,
): Promise<Response> {
  const target = new URL(
    `http://127.0.0.1:${dimension.port}/v1/worlds/${encodeURIComponent(worldId)}/${artifact}`,
  );
  const headers = new Headers({ authorization: `Bearer ${dimension.token}` });
  const revalidator = request.headers.get("if-none-match");
  if (revalidator) headers.set("if-none-match", revalidator);

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutForArtifact(artifact)),
    });
  } catch {
    return unavailable();
  }

  const responseHeaders = new Headers({ "cache-control": "private, no-cache" });
  for (const name of ["content-type", "etag"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  if (upstream.status === 304) {
    return new Response(null, { status: 304, headers: responseHeaders });
  }
  if (!upstream.ok) {
    return new Response(upstream.status === 404 ? "not found" : "unavailable", {
      status: upstream.status === 404 ? 404 : 503,
      headers: responseHeaders,
    });
  }
  return new Response(upstream.body, { status: 200, headers: responseHeaders });
}

function unavailable(): Response {
  return new Response("Vantage stream unavailable", {
    status: 503,
    headers: { "cache-control": "no-store" },
  });
}

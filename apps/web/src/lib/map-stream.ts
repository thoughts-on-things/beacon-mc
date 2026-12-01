// Deliberately not `server-only`: this module is constants and URL builders
// with no credential in it, and the connection addresses have to render in the
// client component that offers to copy them.

import {
  mapDimensionBySlug,
  MAP_DIMENSIONS,
  type MapDimensionDescriptor,
} from "@beacon/shared/map-dimensions";

// Beacon's protocol-v1 face for Vantage clients that speak the map protocol
// directly instead of going through the web viewer. Current clients save one
// aggregate endpoint; the per-dimension builders remain for older releases.
export const MAP_STREAM_PREFIX = "map-stream";

/** The one address Vantage 0.15+ saves for every streamed dimension. */
export function mapStreamEndpoint(origin: string): string {
  return `${origin.replace(/\/+$/, "")}/${MAP_STREAM_PREFIX}/`;
}

export function mapStreamPath(dimension: MapDimensionDescriptor): string {
  return `/${MAP_STREAM_PREFIX}/${dimension.slug}/`;
}

/** The endpoint a player pastes into Vantage Desktop, for each dimension. */
export function mapStreamEndpoints(
  origin: string,
  slugs: readonly string[],
): Array<{ slug: string; label: string; url: string }> {
  const base = origin.replace(/\/+$/, "");
  return MAP_DIMENSIONS.filter((dimension) => slugs.includes(dimension.slug)).map(
    (dimension) => ({
      slug: dimension.slug,
      label: dimension.label,
      url: `${base}${mapStreamPath(dimension)}`,
    }),
  );
}

export function mapStreamDimension(
  slug: string,
): MapDimensionDescriptor | undefined {
  return mapDimensionBySlug(slug);
}

// What `Test connection` reads. Public and, per the protocol, optional — but
// answering it is what lets the client report the protocol version and auth
// mode before the player commits a token.
//
// `auth: "bearer"` rather than `"proxy"`: Beacon does authenticate at its
// edge, but as this beacon's own member, not as an anonymous pass-through, so
// the client must send a credential.
export const MAP_STREAM_DISCOVERY = {
  protocol: 1,
  api: "/v1",
  openapi: "/v1/openapi.json",
  auth: "bearer",
  name: "Beacon",
  connect: { method: "code", redeem: "pair" },
} as const;

/** Kept on the old per-dimension routes during the compatibility window. */
export const MAP_STREAM_LEGACY_DISCOVERY = {
  protocol: 1,
  api: "/v1",
  openapi: "/v1/openapi.json",
  auth: "bearer",
} as const;

// The compatibility routes expose one synthetic world under this id.
export const MAP_STREAM_WORLD_ID = "default";

export const MAP_STREAM_WORLDS = {
  worlds: [
    {
      id: MAP_STREAM_WORLD_ID,
      manifest: `/v1/worlds/${MAP_STREAM_WORLD_ID}/manifest.json`,
    },
  ],
} as const;

/** Build one descriptor per healthy sidecar behind the host proxy. */
export function mapStreamWorlds(slugs: readonly string[]) {
  const present = new Set(slugs);
  return {
    worlds: MAP_DIMENSIONS.filter((dimension) => present.has(dimension.slug)).map(
      (dimension) => ({
        id: dimension.slug,
        manifest: `/v1/worlds/${dimension.slug}/manifest.json`,
        dimension: {
          id: dimension.id,
          slug: dimension.slug,
          label: dimension.label,
          kind: dimension.kind,
        },
      }),
    ),
  };
}

// Beacon's own description of the subset it serves, rather than a copy of the
// sidecar's — the protocol requires discovery to name an OpenAPI document, and
// pointing at one that describes endpoints this route does not have (or that
// 404s outright) is worse than not offering the protocol at all.
export const MAP_STREAM_OPENAPI = {
  openapi: "3.1.0",
  info: {
    title: "Beacon map stream (Vantage protocol v1)",
    version: "1.0.0",
    description:
      "All healthy dimensions of a Beacon-hosted world, served read-only to Vantage clients with a per-player map token.",
  },
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer" },
    },
  },
  paths: {
    "/.well-known/vantage": {
      get: { summary: "Discover the protocol and authentication mode", security: [] },
    },
    "/v1/worlds": { get: { summary: "List worlds exposed to this connection" } },
    "/v1/worlds/{worldId}/manifest.json": {
      get: { summary: "Read the current world manifest" },
    },
    "/v1/worlds/{worldId}/terrain.vtexarr": {
      get: { summary: "Read the current shared texture array" },
    },
    "/v1/worlds/{worldId}/players.json": {
      get: {
        summary: "Read the live player roster",
        description:
          "Present only while this beacon publishes live players. 404 otherwise.",
      },
    },
    "/v1/worlds/{worldId}/tiles/{tile}": {
      get: { summary: "Read or render one advertised geometry tile" },
    },
  },
} as const;

// The read surface mirrors the live proxy's allowlist minus `world.json`,
// which is a Beacon web-viewer index rather than a Vantage artifact.
const ARTIFACT =
  /^(manifest\.json|players\.json|terrain\.vtexarr|tiles\/t\.-?\d+\.-?\d+\.vtile|tiles\/l\d+\.-?\d+\.-?\d+\.vlr)$/;

export function isMapStreamArtifact(artifact: string): boolean {
  return ARTIFACT.test(artifact);
}

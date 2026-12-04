import "server-only";

import type { DirectoryResponse } from "@thoughts-on-things/beacon-protocol/directory";

// The beacon's read-only client for the Atlas public directory API.
//
// The homepage hero renders the live globe — studded with the beacons already
// on the Atlas, with this beacon's own pin centred — from the Atlas's public
// `/api/directory` feed. The home beacon's record is found within that same
// feed by its cached slug, so no separate lookup call is needed.
//
// `BEACON_ATLAS_URL` is a deploy-time env var naming the canonical Beacon
// Atlas. It is optional: with no Atlas configured (e.g. local dev) the globe
// simply renders without the other beacons: never an error.
//
// `BEACON_ATLAS_INTERNAL_URL` is an optional server-only override for the base
// these server-side fetches hit. In production it's unset and the public URL
// is used for both fetching and display. In a dockerised dev stack the Atlas
// is reachable from the web container only by its service name
// (`http://atlas:3100`), while the browser reaches it on a published port
// (`http://localhost:3100`) — so the fetch base and the display URL diverge.
// Setting this points the fetches at the in-network address without touching
// the listing's display URL or the "View on Atlas" links.

const ATLAS_ENV_URL = (process.env.BEACON_ATLAS_URL ?? "").trim();
const ATLAS_INTERNAL_URL = (process.env.BEACON_ATLAS_INTERNAL_URL ?? "").trim();

/** Coerce a host the operator typed into an absolute origin, or null. */
function normalizeBase(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  try {
    return new URL(withScheme).origin;
  } catch {
    return null;
  }
}

/**
 * Fetch the public directory feed from the canonical Atlas. Returns null when
 * no Atlas is configured or it can't be reached: the caller renders the
 * globe with whatever it gets, so a missing Atlas degrades, never breaks.
 */
export async function fetchAtlasDirectory(): Promise<DirectoryResponse | null> {
  const base = normalizeBase(ATLAS_INTERNAL_URL) ?? normalizeBase(ATLAS_ENV_URL);
  if (!base) return null;
  try {
    const res = await fetch(new URL("/api/directory", base), {
      // A globe is fine a few seconds stale; matches the route's own cache.
      next: { revalidate: 30 },
    });
    if (!res.ok) return null;
    return (await res.json()) as DirectoryResponse;
  } catch {
    return null;
  }
}

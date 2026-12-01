// The Atlas public directory API contract.
//
// The Atlas exposes a small, friendly read-only API so a beacon's own
// onboarding flow can render the live globe and resolve where its draft
// listing will land. These are the response shapes for those endpoints —
// the single source of truth both the Atlas (which serves them) and a beacon
// (which fetches them) type against, so the two can never silently disagree.
//
// Everything here is *public*: it is derived from already-public listing
// facts. No credential, owner id, or secret has a field to ride on.

import type { CommunityLocation, JoinPolicy, Region, ServerLocation } from "./index.js";

/** One beacon as the public globe renders it: a pin with a derived place. */
export interface PublicGlobeBeacon {
  /** Public slug: the `/b/[slug]` id and the globe pin key. */
  id: string;
  name: string;
  serverLocation: ServerLocation;
  communityLocation: CommunityLocation;
  /** Short human label derived from tags / modpack. */
  vibe: string;
  /** Whether joining is invite-gated or open to any verified Atlas player. */
  joinPolicy?: JoinPolicy;
  /** Server-reported Minecraft version, when the latest heartbeat provided it. */
  mcVersion?: string;
  /** Public Minecraft connection address, when the operator published one. */
  mcAddress?: string;
  /** Players connected right now. */
  online: number;
  /** Player slot capacity. */
  cap: number;
  /** Whether the server itself is reachable: a beacon with zero players
   *  online may still be `isOnline: true`. Optional for forward-compat with
   *  older Atlas deployments that didn't carry it. */
  isOnline?: boolean;
  /** Map placement, derived deterministically from the slug + community location. */
  lat: number;
  lon: number;
  /** Stable accent colour, keyed off the slug. */
  color: string;
  /** The beacon's public web-app origin (`https://play.example`), when the
   *  operator set one. The desktop launcher uses it to resolve the beacon's
   *  active play target (`GET <publicUrl>/api/play`) and to geo-match an
   *  installed server back to its pin. Absent when the operator left it blank. */
  publicUrl?: string;
  /** The `code` of the {@link PublicAtlasNode} that last ingested this
   *  beacon's heartbeat. Drives the transmission arc on selection.
   *  Optional for forward-compat with older Atlas deployments and beacons
   *  whose last heartbeat predates the introduction of node tracking. */
  lastIngestNode?: string;
}

/**
 * One Atlas node — a running directory process at a real location.
 *
 * Identity is derived from the location, so the `code` is the lower-cased
 * country code plus a slug of the locality (`us-chicago`, `de-frankfurt`).
 * Multiple machines in the same locality collapse to one node by design.
 */
export interface PublicAtlasNode {
  /** Derived from location; never operator-typed. */
  code: string;
  /** Coarse social region for filtering (mirrors `Region` from the manifest). */
  region: Region;
  /** ISO 3166-1 α-2. */
  countryCode: string;
  /** ISO 3166-2 subdivision (optional). */
  subdivisionCode?: string;
  /** City / metro, the human-readable label. */
  locality: string;
  /** Approximate geographic point — the satellite's orbital anchor. */
  lat: number;
  lon: number;
}

/** Directory-wide counters for the globe HUD. */
export interface PublicDirectoryStats {
  beacons: number;
  online: number;
  regions: number;
  versions: number;
}

/** `GET /api/directory`: every publicly listed beacon, plus roll-up counters
 *  and the set of currently-live Atlas nodes. `nodes` is optional for
 *  forward-compat with older Atlas deployments. */
export interface DirectoryResponse {
  beacons: PublicGlobeBeacon[];
  stats: PublicDirectoryStats;
  nodes?: PublicAtlasNode[];
}

/**
 * `GET /api/directory/[beaconId]`: one listing resolved by its opaque
 * `beaconId`. Operator-typed identity (name, locations) is stored on the
 * Atlas listing row, so every field is present from the moment the
 * operator claims the listing — no heartbeat required.
 */
export interface BeaconLookupResponse {
  /** The opaque `beaconId` that was looked up. */
  id: string;
  /** Canonical public slug minted by the Atlas. */
  slug: string;
  name: string;
  /** Listing lifecycle status, e.g. `pending_verification` / `active`. */
  status: string;
  serverLocation: ServerLocation;
  communityLocation: CommunityLocation;
  /** Published globe placement, derived from the community location. */
  lat: number;
  lon: number;
  /** Absolute URL of the public profile page on the Atlas. */
  profileUrl: string;
}

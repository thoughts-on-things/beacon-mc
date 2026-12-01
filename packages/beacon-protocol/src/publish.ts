// Beacon-side publishing: the projector that turns a beacon's runtime state
// into a wire {@link Heartbeat}.
//
// This module is the *single* place a beacon decides what to publish about
// itself. The field allowlist is enforced by construction: `projectHeartbeat`
// reads only the explicit fields below, so a coordinate, an invite code, an
// operator account, or any operator-typed identity field simply has no path
// onto the wire — there is no field to carry it. Atlas owns every operator-
// typed identity (name, addresses, locations, profile copy, privacy, …); the
// beacon publishes only what its running server measures.
//
// Both sides of the beacon use this module: the `apps/web` settings card runs
// it to render the "what the world sees" preview, and the `apps/admin-rpc`
// publisher job runs it to build the heartbeat it POSTs. Because it is one
// pure function, the preview is byte-identical to what is published.

import {
  buildHeartbeat,
  heartbeatSchema,
  type Heartbeat,
  type Loader,
  type RosterEntry,
  type ActivityEntry,
  type VantageStream,
} from "./index.js";

/** The `settings` table key the beacon stores its Atlas listing config under. */
export const ATLAS_LISTING_KEY = "atlas_listing";

/** The project-owned public Atlas a new beacon offers by default. */
export const CANONICAL_ATLAS_URL = "https://beacon-mc.io";

/**
 * What the beacon stores LOCALLY about its Atlas listing. Identity, credentials,
 * and every profile field live elsewhere: the single `client_id`/`client_secret`
 * (env) is the beacon's identity for login, heartbeat, AND directory management,
 * and Atlas is the authoritative source of profile content and visibility. So
 * the beacon only needs two local facts: whether listing is on (the publisher's
 * no-op gate) and the slug Atlas minted (for the `/b/<slug>` deep-link).
 */
export interface AtlasListingSettings {
  /** Operator opt-in to public listing. The publisher skips while false. */
  enabled: boolean;
  /** The public slug Atlas minted, for the `/b/<slug>` deep-link. Empty until known. */
  slug: string;
  /**
   * Explicit opt-in to serving this world through the public Atlas profile.
   * The stream stays on the Beacon; Atlas stores only the capability advertised
   * in the heartbeat. Off by default because explored terrain is sensitive.
   */
  publishMap: boolean;
}

export const DEFAULT_ATLAS_LISTING: AtlasListingSettings = {
  enabled: false,
  slug: "",
  publishMap: false,
};

/**
 * Server-derived facts and live state the publisher gathers, passed to
 * {@link projectHeartbeat}. Nothing here is operator-typed: it is read
 * from the running server itself.
 *
 * `peak7d` and `uptimePct` are deliberately *not* here: rolling history is
 * computed Atlas-side from the heartbeat stream so there is a single source
 * of truth for the public profile's time-series panels. Vantage publishes only
 * a tiny capability here; manifests, textures, and tiles stay on the Beacon.
 */
export interface ProjectionInputs {
  beaconId: string;
  server: {
    /** Minecraft version string. */
    mcVersion: string;
    /** Mod loader / server software. */
    loader: Loader;
    /** Installed mod / plugin names. */
    mods: string[];
    /** Server render distance, in chunks, when known. */
    renderDistance?: number;
    /** How long the current world has existed, in days, when known. */
    worldAgeDays?: number;
    /** On-disk world size, in mebibytes, when known. */
    worldSizeMib?: number;
    /** Federated Vantage stream, present only while public streaming is live.
     *  Typed off the wire schema so a new capability field lands here without
     *  a second declaration to keep in step — the allowlist stays by
     *  construction, it just names one shape instead of restating it. */
    vantage?: VantageStream;
  };
  status: {
    online: boolean;
    playersOnline: number;
    playersMax: number;
    /** Ticks per second, when RCON answered. */
    tps?: number;
    /** Seconds since the Minecraft process started, when known. */
    uptimeSeconds?: number;
  };
  /**
   * Optional opt-in player data. Always forwarded when present; the Atlas
   * applies the `consent_roster` / `consent_activity` listing toggles as a
   * defense-in-depth filter so the publisher need only know whether it has
   * data to send, not what the operator marked consent-wise on the Atlas
   * dashboard. (A future beacon-side opt-in toggle is a separate change.)
   */
  consent?: {
    roster?: RosterEntry[];
    activity?: ActivityEntry[];
  };
  /** When the status was sampled. */
  sampledAt: Date;
}

export type ProjectionResult =
  | { ok: true; heartbeat: Heartbeat }
  | { ok: false; error: string };

/**
 * Project the beacon's runtime state into a validated {@link Heartbeat}.
 *
 * The result is run through `heartbeatSchema` before it is returned, so the
 * heartbeat is sanitized and length-checked exactly as the Atlas will check
 * it: a preview rendered from this is byte-identical to what the publisher
 * sends, and a runtime value that violates the contract surfaces as an
 * `ok: false` error the settings card can show: not a rejected POST later.
 */
export function projectHeartbeat(inputs: ProjectionInputs): ProjectionResult {
  const { server, status, consent } = inputs;

  const manifest = {
    mcVersion: server.mcVersion,
    loader: server.loader,
    mods: server.mods,
    ...(server.renderDistance !== undefined
      ? { renderDistance: server.renderDistance }
      : {}),
    ...(server.worldAgeDays !== undefined
      ? { worldAgeDays: server.worldAgeDays }
      : {}),
    ...(server.worldSizeMib !== undefined
      ? { worldSizeMib: server.worldSizeMib }
      : {}),
    ...(server.vantage !== undefined ? { vantage: server.vantage } : {}),
  };

  const profile =
    consent && (consent.roster?.length || consent.activity?.length)
      ? {
          ...(consent.roster?.length ? { roster: consent.roster } : {}),
          ...(consent.activity?.length ? { activity: consent.activity } : {}),
        }
      : undefined;

  const built = buildHeartbeat(
    inputs.beaconId,
    manifest as Parameters<typeof buildHeartbeat>[1],
    {
      online: status.online,
      playersOnline: status.playersOnline,
      playersMax: status.playersMax,
      ...(status.tps !== undefined ? { tps: status.tps } : {}),
      ...(status.uptimeSeconds !== undefined
        ? { uptimeSeconds: status.uptimeSeconds }
        : {}),
      sampledAt: inputs.sampledAt.toISOString(),
    },
    profile,
  );

  const parsed = heartbeatSchema.safeParse(built);
  if (!parsed.success) {
    const error = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    return { ok: false, error };
  }
  return { ok: true, heartbeat: parsed.data };
}

// ---------------------------------------------------------------------------
// Settings normalization
// ---------------------------------------------------------------------------

/**
 * Coerce an untrusted `settings` JSON blob into a well-formed
 * {@link AtlasListingSettings}. Every field defaults, so a partial or corrupt
 * row never throws.
 */
export function normalizeAtlasListing(input: unknown): AtlasListingSettings {
  const r = isRecord(input) ? input : {};
  return {
    enabled: parseBool(r.enabled, false),
    slug: cleanString(r.slug, "", 64),
    publishMap: parseBool(r.publishMap, false),
  };
}

/**
 * Whether the beacon should advertise its public Vantage stream: the listing
 * must be enabled (publishing at all) and the operator must have opted the map
 * in. Atlas applies `privacy.coords` as the final display gate.
 */
export function shouldPublishMap(listing: AtlasListingSettings): boolean {
  return listing.enabled && listing.publishMap;
}

/**
 * Whether the operator opted into public listing. Local settings-level gate
 * only; the publisher and dashboard additionally require the client credentials
 * in env (a beacon with none can't authenticate to Atlas). Atlas's own `listed`
 * flag is the authoritative directory-visibility source.
 */
export function isPublishable(listing: AtlasListingSettings): boolean {
  return listing.enabled;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["on", "true", "1", "yes"].includes(v)) return true;
    if (["off", "false", "0", "no", ""].includes(v)) return false;
  }
  if (value === null || value === undefined) return fallback;
  return Boolean(value);
}

function cleanString(value: unknown, fallback: string, max: number): string {
  if (typeof value !== "string") return fallback;
  const t = value.normalize("NFC").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max) : t;
}

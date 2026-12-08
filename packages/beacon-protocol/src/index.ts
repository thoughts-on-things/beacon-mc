// @thoughts-on-things/beacon-protocol: the wire contract between a self-hosted beacon and the
// Beacon Atlas directory.
//
// A beacon that opts into public listing POSTs a *heartbeat* to the Atlas on a
// timer. This module is the single source of truth for that shape: the
// beacon's publisher (`@beacon/shared/beacon-publish`) and the Atlas's ingest
// endpoint both validate against the schemas here, so a field is never defined
// in two places. `fixtures.ts` carries canonical heartbeats that the
// conformance tests in this package round-trip through `parseHeartbeat` and
// `invalidBodies` that must be rejected; both are exposed via the `./fixtures`
// subpath so downstream consumers can pin against the same baseline.
//
// ── The three buckets ─────────────────────────────────────────────────────
// A heartbeat is `{ schemaVersion, beaconId, manifest, profile?, status }`.
// The buckets are split by *who owns the data and how often it changes*.
// Atlas owns every operator-typed field (name, description, addresses,
// locations, tags, profile copy, privacy, consent flags): a beacon never
// publishes those over the wire. The heartbeat carries only what the
// running server itself knows or measures:
//
//   manifest: slow-changing server-derived facts. Loader, MC version,
//     installed mods, optional world stats. Always present.
//
//   profile : optional consent-gated opt-in player-identity data
//     (roster, activity). The Atlas listing row carries the consent
//     toggles; the beacon refuses to publish a section the operator
//     hasn't opted into.
//
//   status  : the live, machine-sampled snapshot, re-measured every
//     heartbeat: online flag, player counts, TPS, uptime, peaks. The
//     Atlas independently Server-List-Pings the listing's address and
//     treats the ping as authoritative over these self-reported numbers.
//
// ── Versioning ────────────────────────────────────────────────────────────
// `SCHEMA_VERSION` is the current wire version. The Atlas is version-tolerant
// (see {@link parseHeartbeat}): a newer beacon's extra fields are stripped, an
// older beacon validates as long as it satisfies today's required fields.
// That tolerance only holds for *additive* change: every field added after a
// version's required core must be optional. Re-categorising a field across
// buckets, removing one, or adding a required one is a BREAKING change: it
// needs a `SCHEMA_VERSION` bump and an explicit normalise-on-parse shim, not a
// silent redefinition.
//
// ── Authentication ────────────────────────────────────────────────────────
// A heartbeat is authenticated by a per-listing bearer secret carried in the
// `Authorization: Bearer <beaconSecret>` header: never in this body. The
// Atlas stores only `SHA-256(secret)` and constant-time compares, so a Atlas
// database compromise yields no usable credential. (This is not HMAC: HMAC
// would force the Atlas to hold the raw key. TLS provides transport
// integrity; `status.sampledAt` + {@link checkHeartbeatFreshness} bounds
// replay value without needing a key.)
//
// Heartbeats are untrusted input on the Atlas side: every text field is
// sanitized (NFC, control chars stripped) and length-capped here, in the
// schema, so both sides agree on what is acceptable. Oversize input is
// rejected, never silently truncated.

import { z } from "zod";

/**
 * Current wire-format version. Bumped only on a breaking change: see the
 * versioning note above. Additive-optional fields do not bump it.
 */
export const SCHEMA_VERSION = 1;

/**
 * Hard cap on a heartbeat request body, in bytes. The ingest route rejects a
 * larger body with 413 before parsing. A legitimate worst-case heartbeat: a
 * full 300-entry roster, 300 mods, 50 activity rows: lands around 50 KiB;
 * 64 KiB leaves headroom without letting a beacon flood the endpoint.
 */
export const MAX_HEARTBEAT_BYTES = 64 * 1024;

/**
 * Freshness window for `status.sampledAt`, relative to the Atlas's clock.
 * A heartbeat sampled too far in the past is stale (or replayed); one too far
 * in the future means a badly skewed beacon clock. Both are rejected. The
 * past bound is generous enough to absorb publisher retry/backoff.
 */
export const HEARTBEAT_MAX_AGE_MS = 15 * 60_000;
export const HEARTBEAT_MAX_SKEW_MS = 5 * 60_000;

// ---------------------------------------------------------------------------
// Sanitization
// ---------------------------------------------------------------------------

// C0 and C1 control characters. Stripped from every text field so a beacon
// cannot smuggle terminal escapes or layout characters into a directory card.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

/**
 * Normalize a single-line text field: NFC-normalize, replace C0/C1 control
 * characters with spaces, collapse runs of whitespace, and trim. Applied to
 * every bounded text field before length validation, so the beacon and the
 * Atlas treat input identically.
 */
export function sanitizeText(value: string): string {
  return value
    .normalize("NFC")
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

// A non-empty, single-line text field, sanitized then capped. Sanitization
// runs first so an all-whitespace value collapses to "" and is rejected, and
// an oversize value is rejected (not truncated).
const boundedText = (max: number) =>
  z
    .string()
    .transform(sanitizeText)
    .pipe(z.string().min(1).max(max));

// An https:// URL, trimmed and capped. http:// is rejected: the Atlas is a
// public surface and only links to TLS origins.
const httpsUrl = (max: number) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .refine(isHttpsUrl, { message: "must be a valid https:// URL" }),
    );

// A strict ISO 8601 datetime: `YYYY-MM-DDThh:mm:ss(.sss)?(Z|±hh:mm)`. The
// previous schema accepted anything `Date.parse` tolerated: "2026", a bare
// date, a locale string: which let inconsistent timestamps onto the wire.
// This pins the format so both sides agree, then confirms it is a real,
// in-range instant.
const ISO_8601 =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

const isoDatetime = () =>
  z
    .string()
    .max(40)
    .refine((value) => ISO_8601.test(value) && !Number.isNaN(Date.parse(value)), {
      message: "must be a strict ISO 8601 datetime (YYYY-MM-DDThh:mm:ssZ)",
    });

// ---------------------------------------------------------------------------
// Manifest: a beacon's core public identity
// ---------------------------------------------------------------------------

/** Coarse geographic regions, used for directory filtering. */
export const REGIONS = [
  "na",
  "sa",
  "eu",
  "uk",
  "africa",
  "asia",
  "oce",
  "other",
] as const;

export const regionSchema = z.enum(REGIONS);
export type Region = z.infer<typeof regionSchema>;

/** Granular public placement, still privacy-preserving by default. */
export const coordinateSchema = z.object({
  /** Approximate latitude. Operators should not publish a home address. */
  lat: z.number().min(-85).max(85),
  /** Approximate longitude. Operators should not publish a home address. */
  lon: z.number().min(-180).max(180),
  /** Radius of uncertainty around the point, in kilometres. */
  precisionKm: z.number().int().min(1).max(1000).optional(),
});
export type Coordinates = z.infer<typeof coordinateSchema>;

const publicLocationSchema = z.object({
  /** Coarse region for filtering and fallback placement. */
  region: regionSchema,
  /** ISO 3166-1 alpha-2 country code, e.g. `US`, `CA`, `BR`. */
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  /** State/province/region code or label, e.g. `NY`, `ON`, `Scotland`. */
  subdivisionCode: boundedText(32).optional(),
  /** City/metro/nearest community label. */
  locality: boundedText(80).optional(),
  /**
   * Optional approximate point. If omitted, Atlas places the beacon from the
   * most specific available public geography above.
   */
  coordinates: coordinateSchema.optional(),
});
export const serverLocationSchema = publicLocationSchema;
export type ServerLocation = z.infer<typeof serverLocationSchema>;

export const communityLocationSchema = publicLocationSchema;
export type CommunityLocation = z.infer<typeof communityLocationSchema>;

/**
 * How a player gets into the beacon, surfaced so the Atlas renders the right
 * call to action: `gated` links to the beacon's own `/join` flow (the operator
 * still approves), `open` means Atlas deep-links to a public Minecraft login
 * flow that the beacon auto-approves after re-checking its Atlas profile.
 */
export const joinPolicySchema = z.enum(["gated", "open"]);
export type JoinPolicy = z.infer<typeof joinPolicySchema>;

/**
 * The mod loader / server software a beacon runs: part of core identity.
 * These mirror `@beacon/shared`'s `LoaderId` exactly: a beacon publishes the
 * loader it runs, so the publisher passes the value straight through with no
 * mapping. Keep the two enums in lockstep.
 */
export const loaderSchema = z.enum([
  "vanilla",
  "paper",
  "purpur",
  "folia",
  "fabric",
  "quilt",
  "forge",
  "neoforge",
  "pumpkin",
]);
export type Loader = z.infer<typeof loaderSchema>;

/**
 * A Beacon-hosted Vantage protocol endpoint. Atlas never receives the tile
 * tree: this capability tells the public profile that it may connect directly
 * to the Beacon's public map boundary and speak Vantage protocol v1 there.
 */
export const vantageStreamSchema = z.object({
  protocolVersion: z.literal(1),
  mode: z.literal("live"),
  /**
   * How many dimensions the endpoint serves, when it publishes a `world.json`
   * index naming them. Absent means an older Beacon whose only entry point is
   * `manifest.json` — so its presence, not its value, is what tells a viewer
   * which URL to open. No coordinates ride on this: it is a count.
   */
  dimensions: z.number().int().min(1).max(64).optional(),
});
export type VantageStream = z.infer<typeof vantageStreamSchema>;

/**
 * The slow-changing server-derived facts a beacon publishes about itself.
 * These are values the running server measures or knows about its own
 * runtime, not anything the operator typed. Operator-typed identity
 * (name, description, addresses, locations, tags, …) lives on the Atlas
 * listing row and never crosses this wire.
 *
 * Coordinates, invite codes, the audit log, and any operator account
 * data have no field to ride on. Player identities leave a beacon only
 * through the opt-in `profile.roster` / `profile.activity` fields.
 */
export const manifestSchema = z.object({
  /** Minecraft version string, e.g. "1.21.4". */
  mcVersion: boundedText(32),
  /** Server software / mod loader. */
  loader: loaderSchema,
  /** Installed mods / plugins, by name. */
  mods: z.array(boundedText(64)).max(300).default([]),
  /** Server render distance, in chunks. */
  renderDistance: z.number().int().min(2).max(64).optional(),
  /** How long the current world has existed, in days. */
  worldAgeDays: z.number().int().min(0).max(40_000).optional(),
  /** On-disk world size, in mebibytes. */
  worldSizeMib: z.number().int().min(0).max(100_000_000).optional(),
  /** Public, federated Vantage stream capability. No map bytes ride here. */
  vantage: vantageStreamSchema.optional(),
});

export type BeaconManifest = z.infer<typeof manifestSchema>;

// ---------------------------------------------------------------------------
// Profile: opt-in consent-gated player-identity data
// ---------------------------------------------------------------------------
//
// Everything operator-typed (host name, vibe, rules, host note, events,
// difficulty, Discord invite, per-section privacy) lives on the Atlas
// listing row, not on the wire. The only thing the beacon publishes
// itself is *opt-in player data*: a roster of members and a recent-
// activity feed. Both are absent unless the operator flipped the
// matching consent toggle on the Atlas dashboard.

/** World difficulty: stored on the Atlas listing row, surfaced on `/b/[slug]`. */
export const difficultySchema = z.enum([
  "peaceful",
  "easy",
  "normal",
  "hard",
  "hardcore",
]);
export type Difficulty = z.infer<typeof difficultySchema>;

/**
 * Per-section visibility the host configures on the Atlas dashboard.
 * `public` shows the section to everyone; `members` restricts it to the
 * beacon's members; `hidden` hides it from everyone but the host. The
 * Atlas renders a `members`/`hidden` section as a locked placeholder for
 * visitors. `coords` also gates the federated Vantage world; its bytes stay on
 * the Beacon and never cross the heartbeat wire.
 */
export const privacyLevelSchema = z.enum(["public", "members", "hidden"]);
export type PrivacyLevel = z.infer<typeof privacyLevelSchema>;

/** The profile sections whose visibility a host can configure. */
export const PRIVACY_SECTIONS = [
  "coords",
  "roster",
  "activity",
  "mods",
  "perf",
] as const;
export type PrivacySection = (typeof PRIVACY_SECTIONS)[number];

/** Visibility map, one level per gateable section. Defaults to `public`. */
export const privacySchema = z.object({
  coords: privacyLevelSchema.default("public"),
  roster: privacyLevelSchema.default("public"),
  activity: privacyLevelSchema.default("public"),
  mods: privacyLevelSchema.default("public"),
  perf: privacyLevelSchema.default("public"),
});
export type ProfilePrivacy = z.infer<typeof privacySchema>;

/** A staff/member role, used to tally and badge the roster. */
export const rosterRoleSchema = z.enum([
  "host",
  "admin",
  "mod",
  "builder",
  "member",
]);
export type RosterRole = z.infer<typeof rosterRoleSchema>;

/** One entry in the published roster: opt-in player-identity data. */
export const rosterEntrySchema = z.object({
  name: boundedText(32),
  role: rosterRoleSchema,
  /** Whether this player is connected as of the heartbeat. */
  online: z.boolean().default(false),
});
export type RosterEntry = z.infer<typeof rosterEntrySchema>;

/** The kind of a recent-activity row. */
export const activityKindSchema = z.enum([
  "join",
  "leave",
  "death",
  "advancement",
  "build",
  "broadcast",
]);
export type ActivityKind = z.infer<typeof activityKindSchema>;

/** One row in the published recent-activity feed: opt-in player data. */
export const activityEntrySchema = z.object({
  kind: activityKindSchema,
  /** The player the row is about. Absent for server-level rows. */
  actor: boundedText(32).optional(),
  /** Human-readable detail, e.g. "earned The End" or "was slain by a Warden". */
  detail: boundedText(160),
  /** When it happened, ISO 8601. */
  at: isoDatetime(),
});
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

/** An upcoming community event for the "Up next" panel. Stored on the
 *  Atlas listing row (operator-typed), not on the wire. */
export const eventEntrySchema = z.object({
  at: isoDatetime(),
  title: boundedText(80),
  detail: boundedText(120).optional(),
});
export type EventEntry = z.infer<typeof eventEntrySchema>;

/** A pinned note from the host. Stored on the Atlas listing row. */
export const hostNoteSchema = z.object({
  body: boundedText(600),
  postedAt: isoDatetime(),
});
export type HostNote = z.infer<typeof hostNoteSchema>;

/**
 * The optional opt-in player-data block on a heartbeat. Both fields are
 * gated by the matching consent toggle on the Atlas listing row: the
 * beacon must not publish them unless the operator opted in.
 */
export const profileSchema = z.object({
  /** Published member roster: opt-in player-identity data. */
  roster: z.array(rosterEntrySchema).max(300).optional(),
  /** Published recent-activity feed: opt-in player-identity data. */
  activity: z.array(activityEntrySchema).max(50).optional(),
});
export type BeaconProfile = z.infer<typeof profileSchema>;

// ---------------------------------------------------------------------------
// Status: a beacon's live snapshot
// ---------------------------------------------------------------------------

/**
 * The live, fast-changing slice of a heartbeat: re-measured every tick.
 * Self-reported: the Atlas independently Server-List-Pings `manifest.mcAddress`
 * and treats the ping result as authoritative over these numbers.
 */
export const statusSchema = z.object({
  /** Whether the beacon considers its Minecraft server reachable. */
  online: z.boolean(),
  /** Players currently connected. */
  playersOnline: z.number().int().min(0).max(100_000),
  /** Player slot capacity. */
  playersMax: z.number().int().min(0).max(100_000),
  /** Server ticks per second, 0–20. Drives the Performance panel. */
  tps: z.number().min(0).max(20).optional(),
  /** Seconds since the Minecraft process last started. */
  uptimeSeconds: z.number().int().min(0).optional(),
  /** Rolling uptime reliability, as a percentage 0–100. */
  uptimePct: z.number().min(0).max(100).optional(),
  /**
   * Daily player peaks for the last 7 days, oldest first. Powers the
   * profile's "players, last 7 days" sparkline.
   */
  playersPeak7d: z
    .array(z.number().int().min(0).max(100_000))
    .max(14)
    .optional(),
  /** When this status was sampled, ISO 8601. */
  sampledAt: isoDatetime(),
});

export type BeaconStatusReport = z.infer<typeof statusSchema>;

// ---------------------------------------------------------------------------
// Heartbeat: the full POST body
// ---------------------------------------------------------------------------

// Opaque listing id minted by the Atlas at registration. The bearer secret
// that authenticates a heartbeat travels in an HTTP header, not in this body.
const beaconIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "must be an opaque url-safe id");

export const heartbeatSchema = z.object({
  /** Wire-format version the sending beacon was built against. */
  schemaVersion: z.number().int().min(1),
  /** The listing this heartbeat belongs to. */
  beaconId: beaconIdSchema,
  manifest: manifestSchema,
  /** Optional operator-curated extended block: backs the profile page. */
  profile: profileSchema.optional(),
  status: statusSchema,
});

export type Heartbeat = z.infer<typeof heartbeatSchema>;

/**
 * Stamp a heartbeat with the current {@link SCHEMA_VERSION}. The beacon-side
 * publisher uses this so the version is set in exactly one place.
 */
export function buildHeartbeat(
  beaconId: string,
  manifest: BeaconManifest,
  status: BeaconStatusReport,
  profile?: BeaconProfile,
): Heartbeat {
  return {
    schemaVersion: SCHEMA_VERSION,
    beaconId,
    manifest,
    ...(profile ? { profile } : {}),
    status,
  };
}

export type HeartbeatParseResult =
  | { ok: true; heartbeat: Heartbeat; futureSchema: boolean }
  | { ok: false; error: string };

/**
 * Parse and validate an inbound heartbeat body on the Atlas side.
 *
 * Schema-version tolerant by design: a heartbeat is accepted regardless of its
 * `schemaVersion`. A beacon on a newer version may send extra fields: zod
 * strips unknown keys, so the known shape still validates. A beacon on an
 * older version is fine as long as it satisfies the current required fields;
 * future additive fields must therefore be optional. `futureSchema` flags a
 * heartbeat newer than this build so callers can log or surface it.
 */
export function parseHeartbeat(input: unknown): HeartbeatParseResult {
  const result = heartbeatSchema.safeParse(input);
  if (!result.success) {
    const error = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    return { ok: false, error };
  }
  return {
    ok: true,
    heartbeat: result.data,
    futureSchema: result.data.schemaVersion > SCHEMA_VERSION,
  };
}

export type HeartbeatFreshness =
  | { fresh: true }
  | { fresh: false; reason: "stale" | "future" };

/**
 * Check that a heartbeat's `status.sampledAt` sits inside the freshness
 * window around the Atlas's clock. A too-old sample is `stale` (a delayed or
 * replayed heartbeat); a too-far-ahead sample is `future` (a skewed beacon
 * clock). The ingest route rejects either. This is a key-free replay bound:
 * a captured heartbeat is worthless once it ages past {@link
 * HEARTBEAT_MAX_AGE_MS}.
 */
export function checkHeartbeatFreshness(
  sampledAt: string,
  now: Date = new Date(),
): HeartbeatFreshness {
  const sampled = Date.parse(sampledAt);
  if (Number.isNaN(sampled)) return { fresh: false, reason: "future" };
  const delta = now.getTime() - sampled;
  if (delta > HEARTBEAT_MAX_AGE_MS) return { fresh: false, reason: "stale" };
  if (delta < -HEARTBEAT_MAX_SKEW_MS) return { fresh: false, reason: "future" };
  return { fresh: true };
}

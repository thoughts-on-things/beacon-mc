// Conformance fixtures: canonical heartbeats shared by both sides of the
// wire. The beacon-side publisher's projector test asserts it *produces* one
// of these; the Atlas-side ingest test asserts it *accepts* and stores one of
// these. Because both tests pin the same object, the publisher and the ingest
// can never silently drift apart on the wire shape.
//
// `validHeartbeats` are well-formed and must round-trip through
// `parseHeartbeat`. `invalidBodies` are deliberately malformed and must be
// rejected: each names the rule it violates.
//
// Fixtures are deep-frozen. A consumer that needs to mutate one (e.g. to
// build a near-miss variant) must `cloneFixture` it first.

import {
  buildHeartbeat,
  type BeaconManifest,
  type BeaconProfile,
  type BeaconStatusReport,
  type Heartbeat,
} from "./index.js";

const BEACON_ID = "atlas_3kf9Qz1aBcDeF2gh";

// ── Building blocks ────────────────────────────────────────────────────────

/** The leanest valid manifest: every required field, no optionals. */
const minimalManifest: BeaconManifest = {
  mcVersion: "1.21.4",
  loader: "vanilla",
  mods: [],
};

/** A manifest exercising every optional field. */
const fullManifest: BeaconManifest = {
  mcVersion: "1.21.4",
  loader: "paper",
  mods: ["Create", "Carpet", "FastAsyncWorldEdit"],
  renderDistance: 12,
  worldAgeDays: 420,
  worldSizeMib: 8602,
  vantage: { protocolVersion: 1, mode: "live" },
};

/** The leanest valid status. */
const minimalStatus: BeaconStatusReport = {
  online: true,
  playersOnline: 3,
  playersMax: 20,
  sampledAt: "2026-05-17T12:00:00.000Z",
};

/** A status exercising every optional perf field. */
const fullStatus: BeaconStatusReport = {
  online: true,
  playersOnline: 14,
  playersMax: 24,
  tps: 19.8,
  uptimeSeconds: 86_400,
  uptimePct: 99.7,
  playersPeak7d: [9, 12, 18, 14, 22, 16, 14],
  sampledAt: "2026-05-17T12:00:00.000Z",
};

/** A profile exercising both opt-in fields. */
const fullProfile: BeaconProfile = {
  roster: [
    { name: "mira", role: "host", online: true },
    { name: "kal", role: "admin", online: true },
    { name: "juniper", role: "builder", online: false },
  ],
  activity: [
    {
      kind: "advancement",
      actor: "kal",
      detail: "earned The End",
      at: "2026-05-17T11:00:00.000Z",
    },
    {
      kind: "join",
      actor: "mira",
      detail: "joined the game",
      at: "2026-05-17T11:42:00.000Z",
    },
  ],
};

// ── Valid fixtures ─────────────────────────────────────────────────────────

/** Required fields only, no `profile`: the floor of a valid heartbeat. */
export const minimalHeartbeat: Heartbeat = deepFreeze(
  buildHeartbeat(BEACON_ID, minimalManifest, minimalStatus),
);

/** Every field populated, including the opt-in roster + activity. */
export const fullHeartbeat: Heartbeat = deepFreeze(
  buildHeartbeat(BEACON_ID, fullManifest, fullStatus, fullProfile),
);

/**
 * A rich manifest + status but no `profile` block: a beacon that lists in the
 * directory without opting into the consent-gated player data.
 */
export const profileLessHeartbeat: Heartbeat = deepFreeze(
  buildHeartbeat(BEACON_ID, fullManifest, fullStatus),
);

/** Every valid fixture, keyed by name. */
export const validHeartbeats = {
  minimal: minimalHeartbeat,
  full: fullHeartbeat,
  profileLess: profileLessHeartbeat,
} as const;

// ── Invalid fixtures ───────────────────────────────────────────────────────

/**
 * Deliberately malformed bodies, each violating exactly one rule. Both sides
 * must reject every one. Typed `unknown`: they are not valid `Heartbeat`s.
 */
export const invalidBodies: Record<string, unknown> = {
  // `sampledAt` must be a strict ISO 8601 datetime.
  badDatetime: withStatus({ sampledAt: "last tuesday" }),
  // `loader` must be a known enum member.
  unknownLoader: withManifest({ loader: "bukkit" }),
  // `beaconId` must be opaque and url-safe.
  unsafeBeaconId: { ...cloneFixture(minimalHeartbeat), beaconId: "../../etc" },
  // The whole `manifest` block is required.
  missingManifest: {
    schemaVersion: 1,
    beaconId: BEACON_ID,
    status: cloneFixture(minimalStatus),
  },
  // `mcVersion` is required on the manifest.
  missingMcVersion: withManifest({ mcVersion: undefined }),
};

// ── Helpers ────────────────────────────────────────────────────────────────

/** A mutable deep copy of a (possibly frozen) fixture. */
export function cloneFixture<T>(value: T): T {
  return structuredClone(value);
}

/** A minimal heartbeat with `manifest` fields overridden: for near-misses. */
function withManifest(patch: Record<string, unknown>): unknown {
  const body = cloneFixture(minimalHeartbeat) as Record<string, unknown>;
  const next: Record<string, unknown> = { ...(body.manifest as object) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  body.manifest = next;
  return body;
}

/** A minimal heartbeat with `status` fields overridden: for near-misses. */
function withStatus(patch: Record<string, unknown>): unknown {
  const body = cloneFixture(minimalHeartbeat) as Record<string, unknown>;
  body.status = { ...(body.status as object), ...patch };
  return body;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

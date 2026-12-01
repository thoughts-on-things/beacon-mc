import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ATLAS_LISTING_KEY,
  DEFAULT_ATLAS_LISTING,
  isPublishable,
  normalizeAtlasListing,
  projectHeartbeat,
  shouldPublishMap,
  type AtlasListingSettings,
  type ProjectionInputs,
} from "./publish.js";

function listing(over: Partial<AtlasListingSettings> = {}): AtlasListingSettings {
  return {
    ...DEFAULT_ATLAS_LISTING,
    enabled: true,
    slug: "longshore",
    ...over,
  };
}

function inputs(over: Partial<ProjectionInputs> = {}): ProjectionInputs {
  return {
    beaconId: "atlas_3kf9Qz1aBcDeF2gh",
    server: {
      mcVersion: "1.21.4",
      loader: "paper",
      mods: ["Create", "Carpet"],
      renderDistance: 12,
      vantage: { protocolVersion: 1, mode: "live" },
    },
    status: {
      online: true,
      playersOnline: 14,
      playersMax: 24,
      tps: 19.8,
      uptimeSeconds: 86_400,
    },
    sampledAt: new Date("2026-05-17T12:00:00.000Z"),
    ...over,
  };
}

test("projectHeartbeat builds a valid heartbeat from server-derived state", () => {
  const result = projectHeartbeat(inputs());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const hb = result.heartbeat;
  assert.equal(hb.beaconId, "atlas_3kf9Qz1aBcDeF2gh");
  assert.equal(hb.manifest.loader, "paper");
  assert.equal(hb.manifest.mcVersion, "1.21.4");
  assert.deepEqual(hb.manifest.mods, ["Create", "Carpet"]);
  assert.equal(hb.manifest.renderDistance, 12);
  assert.equal(hb.status.playersOnline, 14);
  assert.equal(hb.status.tps, 19.8);
  assert.deepEqual(hb.manifest.vantage, {
    protocolVersion: 1,
    mode: "live",
  });
  // Profile block stays absent without consent inputs.
  assert.equal(hb.profile, undefined);
});

test("projectHeartbeat emits roster/activity only when consent inputs are present", () => {
  const result = projectHeartbeat(
    inputs({
      consent: {
        roster: [{ name: "mira", role: "host", online: true }],
      },
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.heartbeat.profile?.roster?.length, 1);
  assert.equal(result.heartbeat.profile?.activity, undefined);
});

test("projectHeartbeat enforces the field allowlist by construction", () => {
  // Smuggle disallowed keys into the inputs. The projector reads only named
  // fields, so none of these can reach the wire.
  const dirty = inputs() as ProjectionInputs & {
    server: ProjectionInputs["server"] & {
      spawnX?: number;
      rconPassword?: string;
    };
  };
  dirty.server.spawnX = 128;
  dirty.server.rconPassword = "hunter2";
  const result = projectHeartbeat(dirty);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const wire = JSON.stringify(result.heartbeat);
  for (const leaked of ["spawnX", "rconPassword", "hunter2"]) {
    assert.equal(wire.includes(leaked), false, `"${leaked}" must not leak`);
  }
});

test("projectHeartbeat surfaces a contract violation as an error", () => {
  // An over-long mcVersion fails the manifest cap: the projector reports
  // it instead of letting the publisher POST something the Atlas rejects.
  const result = projectHeartbeat(
    inputs({
      server: { ...inputs().server, mcVersion: "x".repeat(40) },
    }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /mcVersion/);
});

test("projectHeartbeat output round-trips: the preview equals what is sent", () => {
  // The projector validates through heartbeatSchema, so its output is already
  // canonical: JSON-serializing and re-parsing must be a fixed point.
  const result = projectHeartbeat(inputs());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const overWire = JSON.parse(JSON.stringify(result.heartbeat));
  const second = projectHeartbeat(inputs());
  assert.equal(second.ok, true);
  if (second.ok) assert.deepEqual(overWire, second.heartbeat);
});

test("normalizeAtlasListing fills defaults for a partial or corrupt blob", () => {
  assert.deepEqual(normalizeAtlasListing(null), DEFAULT_ATLAS_LISTING);
  assert.deepEqual(normalizeAtlasListing("garbage"), DEFAULT_ATLAS_LISTING);
  assert.equal(DEFAULT_ATLAS_LISTING.enabled, false);
  assert.equal(DEFAULT_ATLAS_LISTING.slug, "");
  assert.equal(DEFAULT_ATLAS_LISTING.publishMap, false);

  const partial = normalizeAtlasListing({
    enabled: true,
    slug: "my-beacon",
    publishMap: true,
  });
  assert.equal(partial.enabled, true);
  assert.equal(partial.slug, "my-beacon");
  assert.equal(partial.publishMap, true);
});

test("normalizeAtlasListing coerces enabled and trims slug", () => {
  // Form posts arrive as strings; the normaliser accepts the usual truthy set.
  assert.equal(normalizeAtlasListing({ enabled: "on" }).enabled, true);
  assert.equal(normalizeAtlasListing({ enabled: "false" }).enabled, false);
  // Slug is whitespace-collapsed and capped, never throws on non-strings.
  assert.equal(normalizeAtlasListing({ slug: "  longshore  " }).slug, "longshore");
  assert.equal(normalizeAtlasListing({ slug: 123 }).slug, "");
  assert.equal(normalizeAtlasListing({ publishMap: "yes" }).publishMap, true);
});

test("shouldPublishMap requires both listing and world opt-ins", () => {
  assert.equal(shouldPublishMap(DEFAULT_ATLAS_LISTING), false);
  assert.equal(shouldPublishMap(listing({ publishMap: false })), false);
  assert.equal(shouldPublishMap(listing({ publishMap: true })), true);
  assert.equal(
    shouldPublishMap(listing({ enabled: false, publishMap: true })),
    false,
  );
});

test("isPublishable reflects the operator opt-in", () => {
  // Settings-level gate only: credentials live in env and are checked by the
  // publisher/dashboard, not here.
  assert.equal(isPublishable(DEFAULT_ATLAS_LISTING), false);
  assert.equal(isPublishable(listing()), true);
  assert.equal(isPublishable(listing({ enabled: false })), false);
});

test("ATLAS_LISTING_KEY is the stable settings-table key", () => {
  assert.equal(ATLAS_LISTING_KEY, "atlas_listing");
});

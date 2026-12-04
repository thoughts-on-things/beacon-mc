import assert from "node:assert/strict";
import { test } from "node:test";

import { findInstalledMatch, isInstalledBeacon } from "./installed";
import type { InstalledServer } from "./library";
import type { PublicGlobeBeacon } from "@thoughts-on-things/beacon-protocol/directory";

function entry(over: Partial<InstalledServer> = {}): InstalledServer {
  return {
    loadoutId: "lo_a",
    beaconOrigin: "http://localhost:3000",
    name: "Hearthside",
    summary: null,
    loader: "fabric",
    mcVersion: "1.21.1",
    lastPlayedAt: 1,
    ...over,
  };
}

function pin(over: Partial<PublicGlobeBeacon> = {}): PublicGlobeBeacon {
  return {
    id: "beacon-dev",
    name: "Beacon Dev",
    serverLocation: { region: "na" },
    communityLocation: { region: "na" },
    vibe: "Survival",
    online: 3,
    cap: 20,
    lat: 1,
    lon: 2,
    color: "#4ade80",
    publicUrl: "http://localhost:3000",
    ...over,
  };
}

test("findInstalledMatch matches an installed server to its directory pin by origin", () => {
  const beacons = [pin({ id: "other", publicUrl: "https://other.example" }), pin()];
  const match = findInstalledMatch(entry(), beacons);
  assert.equal(match?.id, "beacon-dev");
});

test("findInstalledMatch returns null when the server isn't listed", () => {
  const beacons = [pin({ id: "other", publicUrl: "https://other.example" })];
  assert.equal(findInstalledMatch(entry(), beacons), null);
});

test("findInstalledMatch returns null for a pin with no publicUrl", () => {
  const beacons = [pin({ publicUrl: undefined })];
  assert.equal(findInstalledMatch(entry(), beacons), null);
});

test("isInstalledBeacon detects a directory pin the player has installed", () => {
  const library = [entry({ beaconOrigin: "http://localhost:3000" })];
  assert.equal(isInstalledBeacon(pin(), library), true);
  assert.equal(
    isInstalledBeacon(pin({ publicUrl: "https://elsewhere.example" }), library),
    false,
  );
});

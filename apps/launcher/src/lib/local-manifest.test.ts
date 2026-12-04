import assert from "node:assert/strict";
import { test } from "node:test";

import type { PublicGlobeBeacon } from "@thoughts-on-things/beacon-protocol/directory";

import {
  directoryVanillaLoadoutId,
  directoryVanillaManifest,
  directoryVanillaPlayTarget,
  getLocalManifest,
  registerLocalManifest,
} from "./local-manifest";

const BEACON: PublicGlobeBeacon = {
  id: "public",
  name: "Public",
  serverLocation: { region: "na" },
  communityLocation: { region: "na" },
  vibe: "Public - Fun",
  joinPolicy: "open",
  mcVersion: "1.21.4",
  mcAddress: "play.example.com:25570",
  online: 0,
  cap: 100,
  isOnline: true,
  lat: 40,
  lon: -70,
  color: "#37bd61",
  publicUrl: "https://public.example.com",
};

test("directoryVanillaManifest builds a stock client manifest with server address", () => {
  const manifest = directoryVanillaManifest(BEACON);
  assert.ok(manifest);
  assert.equal(manifest.name, "Public");
  assert.equal(manifest.summary, "Public - Fun");
  assert.equal(manifest.mcVersion, "1.21.4");
  assert.equal(manifest.loader, "vanilla");
  assert.equal(manifest.loaderVersion, "");
  assert.deepEqual(manifest.mods, []);
  assert.equal(manifest.serverAddress, "play.example.com:25570");
  assert.ok(manifest.hash);
});

test("directoryVanillaPlayTarget uses the unsupported target version when present", () => {
  const target = directoryVanillaPlayTarget(
    { ...BEACON, mcVersion: undefined },
    {
      loadoutId: "lo_paper",
      name: "Paper",
      summary: null,
      loader: "paper",
      mcVersion: "1.20.1",
      launchable: false,
      shared: true,
    },
  );
  assert.ok(target);
  assert.equal(target.mcVersion, "1.20.1");
  assert.equal(target.loader, "vanilla");
  assert.equal(target.launchable, true);
});

test("directoryVanillaManifest rejects listings without an explicit release", () => {
  assert.equal(directoryVanillaManifest({ ...BEACON, mcVersion: "" }), null);
  assert.equal(directoryVanillaManifest({ ...BEACON, mcVersion: "LATEST" }), null);
});

test("local manifest registry keys by manifest URL", () => {
  const loadoutId = directoryVanillaLoadoutId(BEACON);
  const manifest = directoryVanillaManifest(BEACON);
  assert.ok(manifest);

  registerLocalManifest({ beaconOrigin: BEACON.publicUrl!, loadoutId }, manifest);

  assert.deepEqual(
    getLocalManifest({ beaconOrigin: BEACON.publicUrl!, loadoutId }),
    manifest,
  );
  assert.equal(
    getLocalManifest({ beaconOrigin: "https://other.example.com", loadoutId }),
    null,
  );
});

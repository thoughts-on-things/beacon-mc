import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildLoadout } from "@beacon/shared/loadouts";
import {
  validateLaunchManifest,
  type ClientModEntry,
} from "@beacon/shared/client-pack";
import type { Loadout } from "@beacon/shared/loadouts-service";

import {
  isBeaconLaunchable,
  isVanillaPlayLoadoutId,
  loadoutToLaunchManifest,
  vanillaLaunchManifest,
  vanillaPlayLoadoutId,
} from "./client-pack";

function loadout(input: {
  env?: Record<string, string>;
  clientMods?: ClientModEntry[];
  clientLoader?: string;
  clientLoaderVersion?: string;
}): Loadout {
  return buildLoadout(
    {
      name: "Test loadout",
      description: null,
      worldName: "world",
      env: input.env ?? {},
      modsEnv: "",
      createdByUserId: null,
      clientMods: input.clientMods,
      clientLoader: input.clientLoader,
      clientLoaderVersion: input.clientLoaderVersion,
    },
    { id: "lo_test", createdAt: 1, now: 1 },
  );
}

function mod(): ClientModEntry {
  return {
    provider: "modrinth",
    projectId: "AANobbMI",
    slug: "sodium",
    title: "Sodium",
    iconUrl: null,
    versionId: "v1",
    versionNumber: "0.6.0",
    fileName: "sodium-0.6.0.jar",
    downloadUrl: "https://cdn.modrinth.com/data/AANobbMI/sodium-0.6.0.jar",
    sha1: "a".repeat(40),
    sha512: "b".repeat(128),
    fileSizeBytes: 1024,
    required: true,
    reason: "performance",
  };
}

describe("loadoutToLaunchManifest", () => {
  it("serves a vanilla manifest for a Paper/Vanilla loadout", () => {
    const manifest = loadoutToLaunchManifest(
      loadout({ env: { TYPE: "PAPER", VERSION: "1.21.4" } }),
    );
    assert.ok(manifest);
    assert.equal(manifest.loader, "vanilla");
    assert.equal(manifest.mcVersion, "1.21.4");
    assert.equal(manifest.loaderVersion, "");
    assert.deepEqual(manifest.mods, []);
    assert.equal(manifest.name, "Test loadout");
    assert.ok(manifest.hash);
    assert.equal(isBeaconLaunchable(manifest), true);
  });

  it("serves a vanilla manifest for a Fabric loadout with no configured pack", () => {
    const manifest = loadoutToLaunchManifest(
      loadout({ env: { TYPE: "FABRIC", VERSION: "1.21.4" } }),
    );
    assert.ok(manifest);
    assert.equal(manifest.loader, "vanilla");
    assert.equal(isBeaconLaunchable(manifest), true);
  });

  it("serves the configured client pack untouched", () => {
    const manifest = loadoutToLaunchManifest(
      loadout({
        env: { TYPE: "FABRIC", VERSION: "1.21.4" },
        clientMods: [mod()],
        clientLoaderVersion: "0.16.9",
      }),
    );
    assert.ok(manifest);
    assert.equal(manifest.loader, "fabric");
    assert.equal(manifest.loaderVersion, "0.16.9");
    assert.equal(manifest.mods.length, 1);
    assert.equal(isBeaconLaunchable(manifest), true);
  });

  it("serves a Fabric pack for a Paper server with a clientLoader override (voice chat)", () => {
    // Proximity voice runs the plugin on Paper but the player still needs the
    // Fabric MOD: the loadout carries clientLoader=fabric so the pack targets
    // Fabric even though the server is Paper.
    const manifest = loadoutToLaunchManifest(
      loadout({
        env: { TYPE: "PAPER", VERSION: "1.21.4" },
        clientLoader: "fabric",
        clientLoaderVersion: "0.16.9",
        clientMods: [mod()],
      }),
    );
    assert.ok(manifest);
    assert.equal(manifest.loader, "fabric");
    assert.equal(manifest.loaderVersion, "0.16.9");
    assert.equal(manifest.mods.length, 1);
    assert.equal(isBeaconLaunchable(manifest), true);
  });

  it("serves a Forge pack as launchable through the installer-backed launcher path", () => {
    // Required Forge client mods mean a vanilla client could not join; the
    // pack is served as-is and the launcher runs Forge's official installer.
    const manifest = loadoutToLaunchManifest(
      loadout({
        env: { TYPE: "FORGE", VERSION: "1.21.4" },
        clientMods: [mod()],
        clientLoaderVersion: "54.1.0",
      }),
    );
    assert.ok(manifest);
    assert.equal(manifest.loader, "forge");
    assert.equal(isBeaconLaunchable(manifest), true);
  });

  it("returns null without an explicit release version", () => {
    assert.equal(
      loadoutToLaunchManifest(loadout({ env: { TYPE: "PAPER" } })),
      null,
    );
    assert.equal(
      loadoutToLaunchManifest(
        loadout({ env: { TYPE: "PAPER", VERSION: "LATEST" } }),
      ),
      null,
    );
  });
});

describe("vanillaLaunchManifest", () => {
  it("builds a launchable stock-client manifest the trust gate accepts", () => {
    const manifest = vanillaLaunchManifest("Weekend Realm", "1.21.4");
    assert.ok(manifest);
    assert.equal(manifest.name, "Weekend Realm");
    assert.equal(manifest.loader, "vanilla");
    assert.equal(manifest.mcVersion, "1.21.4");
    assert.equal(manifest.loaderVersion, "");
    assert.deepEqual(manifest.mods, []);
    assert.ok(manifest.hash);
    assert.equal(isBeaconLaunchable(manifest), true);
    // The launcher applies this exact gate before installing anything.
    assert.deepEqual(validateLaunchManifest(manifest), { ok: true, errors: [] });
  });

  it("returns null without an explicit release version", () => {
    assert.equal(vanillaLaunchManifest("Server", ""), null);
    assert.equal(vanillaLaunchManifest("Server", "LATEST"), null);
    assert.equal(vanillaLaunchManifest("Server", "1.21.4-rc1"), null);
  });
});

describe("vanillaPlayLoadoutId", () => {
  it("derives a per-beacon id in the reserved namespace", () => {
    const id = vanillaPlayLoadoutId("https://play.example:8443");
    assert.equal(id, "vanilla-play-example-8443");
    assert.equal(isVanillaPlayLoadoutId(id), true);
    // Two beacons never share an id (the launcher keys installs by id alone).
    assert.notEqual(id, vanillaPlayLoadoutId("http://localhost:3000"));
  });

  it("recognises only the reserved namespace", () => {
    assert.equal(isVanillaPlayLoadoutId("vanilla"), true);
    assert.equal(isVanillaPlayLoadoutId("vanilla-localhost-3000"), true);
    assert.equal(isVanillaPlayLoadoutId("lo_8fa2c1"), false);
    assert.equal(
      isVanillaPlayLoadoutId("0d6cf2a1-7b59-4a93-9e1c-2f5a9c1d4e88"),
      false,
    );
    assert.equal(isVanillaPlayLoadoutId("loadout-1718000000000-ab12cd34"), false);
    assert.equal(isVanillaPlayLoadoutId("VANILLA"), false);
  });
});

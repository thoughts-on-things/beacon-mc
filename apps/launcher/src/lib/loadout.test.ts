import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clientModEntryFromProvider,
  type ClientModEntry,
} from "@beacon/shared/client-pack";

import { loadoutManifestUrl, parseLoadoutManifest } from "./loadout";

function validMod(over: Partial<ClientModEntry> = {}): ClientModEntry {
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
    ...over,
  };
}

function validManifest(over: Record<string, unknown> = {}) {
  return {
    name: "Forgewright client",
    summary: "Performance pack",
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    mods: [validMod()],
    hash: "abc123",
    ...over,
  };
}

test("loadoutManifestUrl builds the contract path and encodes the id", () => {
  assert.equal(
    loadoutManifestUrl({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
    "https://play.example/i/lo_x/manifest.json",
  );
  assert.equal(
    loadoutManifestUrl({ beaconOrigin: "https://play.example", loadoutId: "a/b" }),
    "https://play.example/i/a%2Fb/manifest.json",
  );
  // The URL carries no credential — member-only access is authorized by the
  // bearer session on the request, not a query token.
  assert.equal(
    loadoutManifestUrl({ beaconOrigin: "https://play.example", loadoutId: "lo_private" }),
    "https://play.example/i/lo_private/manifest.json",
  );
});

test("parseLoadoutManifest accepts a valid, trusted pack", () => {
  const pack = parseLoadoutManifest(validManifest());
  assert.equal(pack.mcVersion, "1.21.4");
  assert.equal(pack.loader, "fabric");
  assert.equal(pack.mods.length, 1);
  assert.equal(pack.mods[0]?.slug, "sodium");
  assert.equal(pack.name, "Forgewright client");
});

test("parseLoadoutManifest defaults a missing name/summary/hash", () => {
  const pack = parseLoadoutManifest(
    validManifest({ name: undefined, summary: undefined, hash: undefined }),
  );
  assert.equal(pack.name, "Client pack");
  assert.equal(pack.summary, null);
  assert.equal(pack.hash, "");
});

test("parseLoadoutManifest accepts a vanilla manifest (nothing to install)", () => {
  const pack = parseLoadoutManifest(
    validManifest({ loader: "vanilla", loaderVersion: "", mods: [] }),
  );
  assert.equal(pack.loader, "vanilla");
  assert.equal(pack.loaderVersion, "");
  assert.equal(pack.mods.length, 0);
});

test("parseLoadoutManifest rejects a vanilla manifest carrying mods or a loader build", () => {
  assert.throws(
    () => parseLoadoutManifest(validManifest({ loader: "vanilla", loaderVersion: "" })),
    /Untrusted or invalid/i,
  );
  assert.throws(
    () =>
      parseLoadoutManifest(
        validManifest({ loader: "vanilla", loaderVersion: "0.16.9", mods: [] }),
      ),
    /Untrusted or invalid/i,
  );
});

test("parseLoadoutManifest rejects non-objects", () => {
  for (const bad of [null, undefined, 42, "nope", []]) {
    assert.throws(() => parseLoadoutManifest(bad as unknown));
  }
});

test("parseLoadoutManifest rejects an unsupported loader", () => {
  assert.throws(
    () => parseLoadoutManifest(validManifest({ loader: "modloader" })),
    /unsupported loader/i,
  );
});

test("parseLoadoutManifest rejects missing version fields", () => {
  assert.throws(
    () => parseLoadoutManifest(validManifest({ mcVersion: 123 })),
    /version fields/i,
  );
});

test("parseLoadoutManifest rejects a mod from an untrusted host", () => {
  const manifest = validManifest({
    mods: [validMod({ downloadUrl: "https://evil.example/sodium.jar" })],
  });
  assert.throws(() => parseLoadoutManifest(manifest), /Untrusted or invalid/i);
});

test("parseLoadoutManifest rejects a mod missing file metadata", () => {
  const manifest = validManifest({ mods: [validMod({ sha1: "" })] });
  assert.throws(() => parseLoadoutManifest(manifest), /Untrusted or invalid/i);
});

test("parseLoadoutManifest accepts a sha1-only mod (CurseForge has no sha512)", () => {
  const manifest = validManifest({ mods: [validMod({ sha512: "" })] });
  assert.doesNotThrow(() => parseLoadoutManifest(manifest));
});

test("parseLoadoutManifest rejects a malformed mod entry (would be silently dropped)", () => {
  // No slug -> the permissive coercer drops it -> count mismatch -> reject,
  // rather than installing a quietly shorter pack.
  const manifest = validManifest({ mods: [{ versionId: "v1", title: "x" }] });
  assert.throws(() => parseLoadoutManifest(manifest), /malformed/i);
});

test("parseLoadoutManifest requires a loader version when mods are present", () => {
  assert.throws(
    () => parseLoadoutManifest(validManifest({ loaderVersion: "" })),
    /Untrusted or invalid/i,
  );
});

// Producer/consumer contract: the real manifest's mods come from
// `clientModEntryFromProvider` (the same deriver the .mrpack uses), not the
// hand-built fixture above. Lock that a fully-resolved Modrinth mod satisfies
// the gate this consumer applies — otherwise every real loadout would error.
test("a fully-resolved Modrinth mod (the real producer shape) passes the gate", () => {
  const mod = clientModEntryFromProvider({
    project: {
      provider: "modrinth",
      projectId: "AANobbMI",
      slug: "sodium",
      title: "Sodium",
      iconUrl: null,
    },
    version: { versionId: "v1", versionNumber: "0.6.0" },
    file: {
      filename: "sodium-0.6.0.jar",
      url: "https://cdn.modrinth.com/data/AANobbMI/versions/v1/sodium-0.6.0.jar",
      hashSha1: "a".repeat(40),
      hashSha512: "b".repeat(128),
      sizeBytes: 1024,
    },
    required: true,
  });
  const pack = parseLoadoutManifest(validManifest({ mods: [mod] }));
  assert.equal(pack.mods.length, 1);
  assert.equal(pack.mods[0]?.slug, "sodium");
});

test("an unresolved mod (Modrinth couldn't pin a file) is rejected, not half-installed", () => {
  const unresolved = clientModEntryFromProvider({
    project: {
      provider: "modrinth",
      projectId: "p",
      slug: "missing",
      title: "Missing",
      iconUrl: null,
    },
    version: null,
    file: null,
    required: true,
  });
  // An unresolved entry has an empty versionId, so the coercer drops it and the
  // count-mismatch guard rejects the pack — either way it never half-installs.
  assert.throws(
    () => parseLoadoutManifest(validManifest({ mods: [unresolved] })),
    /malformed/i,
  );
});

test("parseLoadoutManifest normalizes a valid join address and drops a bad one", () => {
  const withAddress = parseLoadoutManifest(
    validManifest({ serverAddress: "play.example.com:25565" }),
  );
  // Normalized: the default port is omitted (SRV-friendly, like a manual join).
  assert.equal(withAddress.serverAddress, "play.example.com");

  const explicitPort = parseLoadoutManifest(
    validManifest({ serverAddress: "play.example.com:25570" }),
  );
  assert.equal(explicitPort.serverAddress, "play.example.com:25570");

  // Advisory field: malformed/absent never fails the manifest, just no auto-join.
  const malformed = parseLoadoutManifest(validManifest({ serverAddress: "a b c" }));
  assert.equal(malformed.serverAddress, undefined);
  const absent = parseLoadoutManifest(validManifest());
  assert.equal(absent.serverAddress, undefined);
});

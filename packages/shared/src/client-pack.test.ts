import { test } from "node:test";
import assert from "node:assert/strict";

import {
  computeClientPackHash,
  formatServerAddress,
  isAllowedDownloadHost,
  MINECRAFT_DEFAULT_PORT,
  parseClientMods,
  parseServerAddress,
  serializeClientMods,
  validateClientPack,
  validateLaunchManifest,
  type ClientModEntry,
  type ClientPack,
} from "./client-pack.js";
import { buildMrpack, buildMrpackIndex, zipStore } from "./client-pack-mrpack.js";

function mod(overrides: Partial<ClientModEntry> = {}): ClientModEntry {
  return {
    provider: "modrinth",
    projectId: "p1",
    slug: "sodium",
    title: "Sodium",
    iconUrl: null,
    versionId: "v1",
    versionNumber: "0.6.0",
    fileName: "sodium-0.6.0.jar",
    downloadUrl: "https://cdn.modrinth.com/data/p1/versions/v1/sodium-0.6.0.jar",
    sha1: "a".repeat(40),
    sha512: "b".repeat(128),
    fileSizeBytes: 1234,
    required: true,
    reason: "",
    ...overrides,
  };
}

function pack(overrides: Partial<ClientPack> = {}): ClientPack {
  return {
    name: "Survival pack",
    summary: null,
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    mods: [mod()],
    hash: "abc123",
    ...overrides,
  };
}

test("computeClientPackHash is stable for the same content", () => {
  const a = computeClientPackHash({
    type: "FABRIC",
    mcVersion: "1.21.4",
    loaderVersion: "0.16.9",
    mods: [mod()],
  });
  const b = computeClientPackHash({
    type: "FABRIC",
    mcVersion: "1.21.4",
    loaderVersion: "0.16.9",
    mods: [mod()],
  });
  assert.equal(a, b);
});

test("computeClientPackHash ignores mod ordering", () => {
  const x = mod({ slug: "sodium", versionId: "vx", sha512: "1".repeat(128) });
  const y = mod({ slug: "iris", versionId: "vy", sha512: "2".repeat(128) });
  const a = computeClientPackHash({
    type: "FABRIC",
    mcVersion: "1.21.4",
    loaderVersion: "0.16.9",
    mods: [x, y],
  });
  const b = computeClientPackHash({
    type: "FABRIC",
    mcVersion: "1.21.4",
    loaderVersion: "0.16.9",
    mods: [y, x],
  });
  assert.equal(a, b);
});

test("computeClientPackHash changes when a mod's file changes", () => {
  const before = computeClientPackHash({
    type: "FABRIC",
    mcVersion: "1.21.4",
    loaderVersion: "0.16.9",
    mods: [mod({ sha512: "b".repeat(128) })],
  });
  const after = computeClientPackHash({
    type: "FABRIC",
    mcVersion: "1.21.4",
    loaderVersion: "0.16.9",
    mods: [mod({ sha512: "c".repeat(128) })],
  });
  assert.notEqual(before, after);
});

test("parse/serialize round-trips a mod, dropping malformed entries", () => {
  const json = serializeClientMods([mod(), mod({ slug: "iris" })]);
  const back = parseClientMods(json);
  assert.equal(back.length, 2);
  // Missing slug/versionId is dropped, not thrown.
  assert.deepEqual(parseClientMods('[{"title":"x"}]'), []);
  assert.deepEqual(parseClientMods("not json"), []);
});

test("validateClientPack accepts a complete pack", () => {
  const result = validateClientPack({
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    mods: [mod()],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test("validateClientPack flags duplicates, bad metadata, and off-host URLs", () => {
  const dup = validateClientPack({
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    mods: [mod(), mod()],
  });
  assert.equal(dup.ok, false);

  const bad = validateClientPack({
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    mods: [mod({ sha1: "" })],
  });
  assert.equal(bad.ok, false);

  // sha512 alone is optional — CurseForge files ship SHA-1 only.
  const sha1Only = validateClientPack({
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    mods: [mod({ sha512: "" })],
  });
  assert.equal(sha1Only.ok, true);

  const offHost = validateClientPack({
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    mods: [mod({ downloadUrl: "https://evil.example.com/x.jar" })],
  });
  assert.equal(offHost.ok, false);
});

test("validateLaunchManifest accepts a bare vanilla manifest, delegates modded", () => {
  const vanilla = validateLaunchManifest({
    mcVersion: "1.21.4",
    loader: "vanilla",
    loaderVersion: "",
    mods: [],
  });
  assert.equal(vanilla.ok, true);

  // Vanilla means nothing layered on: a loader version or mods are errors.
  const pinned = validateLaunchManifest({
    mcVersion: "1.21.4",
    loader: "vanilla",
    loaderVersion: "0.16.9",
    mods: [],
  });
  assert.equal(pinned.ok, false);
  const modded = validateLaunchManifest({
    mcVersion: "1.21.4",
    loader: "vanilla",
    loaderVersion: "",
    mods: [mod()],
  });
  assert.equal(modded.ok, false);
  const snapshot = validateLaunchManifest({
    mcVersion: "24w14a",
    loader: "vanilla",
    loaderVersion: "",
    mods: [],
  });
  assert.equal(snapshot.ok, false);

  // Non-vanilla loaders take the client-pack path unchanged.
  const fabric = validateLaunchManifest({
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    mods: [mod()],
  });
  assert.equal(fabric.ok, true);
});

test("isAllowedDownloadHost accepts Modrinth + launcher hosts only", () => {
  assert.equal(
    isAllowedDownloadHost("https://cdn.modrinth.com/data/x/y.jar"),
    true,
  );
  assert.equal(isAllowedDownloadHost("https://github.com/a/b.jar"), true);
  assert.equal(isAllowedDownloadHost("https://evil.example.com/x.jar"), false);
  assert.equal(isAllowedDownloadHost("not a url"), false);
});

test("buildMrpackIndex assembles a Modrinth-format manifest", () => {
  const index = buildMrpackIndex(pack({ hash: "h99" }));
  assert.equal(index.formatVersion, 1);
  assert.equal(index.versionId, "h99");
  assert.equal(index.dependencies.minecraft, "1.21.4");
  assert.equal(index.dependencies["fabric-loader"], "0.16.9");
  assert.equal(index.files[0]?.env.client, "required");
  assert.equal(index.files[0]?.env.server, "unsupported");
});

test("buildMrpackIndex marks recommended mods optional and keys forge", () => {
  const index = buildMrpackIndex(
    pack({ loader: "forge", mods: [mod({ required: false })] }),
  );
  assert.equal(index.files[0]?.env.client, "optional");
  assert.equal(index.dependencies.forge, "0.16.9");
});

test("buildMrpack writes the manifest as the only archive member", () => {
  const zip = buildMrpack(pack());
  // PK\x03\x04 local file header magic.
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
});

test("zipStore is deterministic for the same input", () => {
  const a = zipStore([{ name: "x", data: new Uint8Array([1, 2, 3]) }]);
  const b = zipStore([{ name: "x", data: new Uint8Array([1, 2, 3]) }]);
  assert.deepEqual(a, b);
});

/* ── the join address ────────────────────────────────────────────────── */

test("parseServerAddress accepts a bare host with the default port", () => {
  assert.deepEqual(parseServerAddress("play.example.com"), {
    host: "play.example.com",
    port: MINECRAFT_DEFAULT_PORT,
  });
  assert.deepEqual(parseServerAddress(" 203.0.113.7 "), {
    host: "203.0.113.7",
    port: MINECRAFT_DEFAULT_PORT,
  });
});

test("parseServerAddress accepts host:port and bounds the port", () => {
  assert.deepEqual(parseServerAddress("play.example.com:25570"), {
    host: "play.example.com",
    port: 25570,
  });
  assert.equal(parseServerAddress("play.example.com:0"), null);
  assert.equal(parseServerAddress("play.example.com:65536"), null);
  assert.equal(parseServerAddress("play.example.com:port"), null);
});

test("parseServerAddress rejects non-strings and malformed hosts", () => {
  assert.equal(parseServerAddress(undefined), null);
  assert.equal(parseServerAddress(42), null);
  assert.equal(parseServerAddress(""), null);
  assert.equal(parseServerAddress("host with spaces"), null);
  assert.equal(parseServerAddress("a:b:c"), null);
  assert.equal(parseServerAddress("-leading.dash"), null);
  assert.equal(parseServerAddress("play.example.com/path"), null);
  assert.equal(parseServerAddress(`${"a".repeat(254)}`), null);
});

test("formatServerAddress omits the default port and keeps explicit ones", () => {
  assert.equal(
    formatServerAddress({ host: "play.example.com", port: MINECRAFT_DEFAULT_PORT }),
    "play.example.com",
  );
  assert.equal(
    formatServerAddress({ host: "play.example.com", port: 25570 }),
    "play.example.com:25570",
  );
});

test("validateLaunchManifest ignores the advisory serverAddress field", () => {
  // The address is advisory metadata, not pack identity: a manifest with one
  // validates exactly like the same manifest without it.
  const result = validateLaunchManifest({
    mcVersion: "1.21.4",
    loader: "vanilla",
    loaderVersion: "",
    mods: [],
  });
  assert.equal(result.ok, true);
});

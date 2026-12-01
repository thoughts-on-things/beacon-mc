import assert from "node:assert/strict";
import { test } from "node:test";

import {
  javaMajorForMinecraft,
  manifestUrl,
  resolveInstance,
  type LoadoutManifest,
} from "./manifest.js";
import type { VersionResolution } from "./types.js";

test("manifestUrl builds the beacon loadout manifest URL", () => {
  assert.equal(
    manifestUrl({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
    "https://play.example/i/lo_x/manifest.json",
  );
  // The id is URL-encoded; the URL carries no credential (member-only access is
  // authorized by the bearer session on the request).
  assert.equal(
    manifestUrl({ beaconOrigin: "https://play.example", loadoutId: "a/b" }),
    "https://play.example/i/a%2Fb/manifest.json",
  );
});

const VERSION: VersionResolution = {
  artifacts: [],
  mainClass: "net.minecraft.client.main.Main",
  classpath: ["client.jar"],
  assetIndexId: "19",
  javaMajor: 21,
  jvmArgs: [],
  gameArgs: [],
};

function vanillaManifest(over: Partial<LoadoutManifest> = {}): LoadoutManifest {
  return {
    name: "Bare beacon",
    summary: null,
    mcVersion: "1.21.4",
    loader: "vanilla",
    loaderVersion: "",
    mods: [],
    hash: "h",
    ...over,
  };
}

test("resolveInstance carries a valid advertised join address", () => {
  const resolved = resolveInstance({
    manifest: vanillaManifest({ serverAddress: "play.example.com:25570" }),
    loadoutId: "lo_x",
    version: VERSION,
  });
  assert.deepEqual(resolved.server, { host: "play.example.com", port: 25570 });
});

test("resolveInstance drops a malformed join address instead of failing", () => {
  const resolved = resolveInstance({
    manifest: vanillaManifest({ serverAddress: "not a host!" }),
    loadoutId: "lo_x",
    version: VERSION,
  });
  assert.equal(resolved.server, undefined);
  // And no address at all is the pre-feature behavior.
  const bare = resolveInstance({
    manifest: vanillaManifest(),
    loadoutId: "lo_x",
    version: VERSION,
  });
  assert.equal(bare.server, undefined);
});

test("javaMajorForMinecraft maps year-based releases to Java 25", () => {
  // 26.x is year-based: its second component is the drop, not a 1.x minor.
  assert.equal(javaMajorForMinecraft("26.1"), 25);
  assert.equal(javaMajorForMinecraft("26.1.2"), 25);
  assert.equal(javaMajorForMinecraft("26.2"), 25);
  assert.equal(javaMajorForMinecraft("26.3"), 25);
  // Pre-releases/snapshots don't parse as releases: assume the modern runtime.
  assert.equal(javaMajorForMinecraft("26.3-rc-1"), 25);
});

test("javaMajorForMinecraft keeps the 1.x table", () => {
  assert.equal(javaMajorForMinecraft("1.21.11"), 21);
  assert.equal(javaMajorForMinecraft("1.20.5"), 21);
  assert.equal(javaMajorForMinecraft("1.20.4"), 17);
  assert.equal(javaMajorForMinecraft("1.18"), 17);
  assert.equal(javaMajorForMinecraft("1.17.1"), 16);
  assert.equal(javaMajorForMinecraft("1.16.5"), 8);
});

test("resolveInstance prefers the version JSON's javaVersion over the table", () => {
  const resolved = resolveInstance({
    manifest: vanillaManifest({ mcVersion: "26.3" }),
    loadoutId: "lo_x",
    version: { ...VERSION, javaMajor: 26 },
  });
  assert.equal(resolved.java.major, 26);
  const fallback = resolveInstance({
    manifest: vanillaManifest({ mcVersion: "26.3" }),
    loadoutId: "lo_x",
    version: { ...VERSION, javaMajor: 0 },
  });
  assert.equal(fallback.java.major, 25);
});

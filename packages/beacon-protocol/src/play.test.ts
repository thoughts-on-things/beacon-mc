import assert from "node:assert/strict";
import { test } from "node:test";

import { buildPlayUri, parseActivePlayTarget, parsePlayUri } from "./play.js";

test("buildPlayUri → parsePlayUri round-trips origin + loadout", () => {
  const target = {
    beaconOrigin: "https://play.example",
    loadoutId: "lo_8fa2c1",
  };
  const uri = buildPlayUri(target);
  assert.equal(parsePlayUri(uri)?.beaconOrigin, target.beaconOrigin);
  assert.equal(parsePlayUri(uri)?.loadoutId, target.loadoutId);
});

test("buildPlayUri emits no credential — the link is just loadout + origin", () => {
  const uri = buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_private" });
  assert.equal(new URL(uri).searchParams.get("token"), null);
  assert.deepEqual(parsePlayUri(uri), {
    beaconOrigin: "https://play.example",
    loadoutId: "lo_private",
  });
});

test("buildPlayUri normalizes the origin (drops path, keeps port)", () => {
  const uri = buildPlayUri({
    beaconOrigin: "http://localhost:3000/some/path",
    loadoutId: "lo_x",
  });
  assert.equal(parsePlayUri(uri)?.beaconOrigin, "http://localhost:3000");
});

test("buildPlayUri rejects a non-http origin and an empty id", () => {
  assert.throws(() =>
    buildPlayUri({ beaconOrigin: "ftp://nope", loadoutId: "lo_x" }),
  );
  assert.throws(() =>
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "  " }),
  );
});

test("parsePlayUri accepts a hand-written link and ignores any legacy token", () => {
  const target = parsePlayUri(
    "beacon://play/lo_abc?host=https%3A%2F%2Fbeacon.example%3A8443&token=ignored",
  );
  assert.deepEqual(target, {
    beaconOrigin: "https://beacon.example:8443",
    loadoutId: "lo_abc",
  });
});

test("parsePlayUri rejects malformed or hostile links", () => {
  // Not a beacon: URL.
  assert.equal(parsePlayUri("https://play.example/i/lo_x"), null);
  // Wrong action segment.
  assert.equal(parsePlayUri("beacon://open/lo_x?host=https://a.example"), null);
  // Missing host.
  assert.equal(parsePlayUri("beacon://play/lo_x"), null);
  // Non-http host (e.g. a file:// origin).
  assert.equal(
    parsePlayUri("beacon://play/lo_x?host=file%3A%2F%2F%2Fetc"),
    null,
  );
  // Missing loadout id.
  assert.equal(parsePlayUri("beacon://play/?host=https://a.example"), null);
  // Garbage.
  assert.equal(parsePlayUri("not a url"), null);
});

test("parseActivePlayTarget accepts a well-formed payload", () => {
  const target = parseActivePlayTarget({
    loadoutId: "lo_dev-default",
    name: "Hearthside client mods",
    summary: "Cozy vanilla-plus.",
    loader: "fabric",
    mcVersion: "1.21.1",
    launchable: true,
    shared: true,
  });
  assert.deepEqual(target, {
    loadoutId: "lo_dev-default",
    name: "Hearthside client mods",
    summary: "Cozy vanilla-plus.",
    loader: "fabric",
    mcVersion: "1.21.1",
    launchable: true,
    shared: true,
  });
});

test("parseActivePlayTarget coerces a missing summary to null", () => {
  const target = parseActivePlayTarget({
    loadoutId: "lo_x",
    name: "Pack",
    loader: "quilt",
    mcVersion: "1.21.4",
    launchable: false,
    shared: false,
  });
  assert.equal(target?.summary, null);
});

test("parseActivePlayTarget rejects malformed payloads", () => {
  assert.equal(parseActivePlayTarget(null), null);
  assert.equal(parseActivePlayTarget("nope"), null);
  // Missing loadoutId.
  assert.equal(
    parseActivePlayTarget({ name: "P", loader: "fabric", mcVersion: "1", launchable: true, shared: true }),
    null,
  );
  // Non-boolean launchable.
  assert.equal(
    parseActivePlayTarget({ loadoutId: "x", name: "P", loader: "fabric", mcVersion: "1", launchable: "yes", shared: true }),
    null,
  );
});

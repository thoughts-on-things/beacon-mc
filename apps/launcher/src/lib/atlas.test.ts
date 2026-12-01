import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ATLAS_PUBLIC_URL,
  DEFAULT_ATLAS_PUBLIC_URL,
  atlasPageUrl,
  beaconProfileUrl,
  isTrustedAtlasOrigin,
  skinUrl,
} from "./atlas";

test("Atlas defaults to the public production directory", () => {
  assert.equal(DEFAULT_ATLAS_PUBLIC_URL, "https://beacon-mc.io");
  assert.equal(ATLAS_PUBLIC_URL, DEFAULT_ATLAS_PUBLIC_URL);
});

test("Atlas public URLs are built from the configured origin", () => {
  assert.equal(beaconProfileUrl("friends"), "https://beacon-mc.io/b/friends");
  assert.equal(atlasPageUrl("/terms"), "https://beacon-mc.io/terms");
  assert.equal(
    skinUrl("Notch"),
    "https://beacon-mc.io/api/skin/Notch",
  );
});

test("isTrustedAtlasOrigin accepts the configured Atlas and loopback", () => {
  assert.equal(isTrustedAtlasOrigin("https://beacon-mc.io"), true);
  assert.equal(
    isTrustedAtlasOrigin("https://beacon-mc.io/api/auth/beacon/launcher/assert"),
    true,
  );
  // A local `just launcher-app` Atlas: a remote attacker can't aim an issuer at
  // the user's own machine, so the Microsoft token can't be exfiltrated there.
  assert.equal(isTrustedAtlasOrigin("http://localhost:3100"), true);
  assert.equal(
    isTrustedAtlasOrigin("http://127.0.0.1:3100/api/auth/beacon/launcher/assert"),
    true,
  );
});

test("isTrustedAtlasOrigin rejects an untrusted broker (the exfiltration vector)", () => {
  // A crafted beacon://play host naming its own server as the "Atlas".
  assert.equal(isTrustedAtlasOrigin("https://attacker.example"), false);
  // Suffix / prefix look-alikes must not pass the strict origin check.
  assert.equal(isTrustedAtlasOrigin("https://beacon-mc.io.attacker.example"), false);
  assert.equal(isTrustedAtlasOrigin("https://notbeacon-mc.io"), false);
  assert.equal(isTrustedAtlasOrigin("not a url"), false);
  assert.equal(isTrustedAtlasOrigin(""), false);
});

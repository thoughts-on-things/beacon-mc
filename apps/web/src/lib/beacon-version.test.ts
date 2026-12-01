import assert from "node:assert/strict";
import test from "node:test";
import { beaconVersionLabel } from "./beacon-version.js";

test("beaconVersionLabel makes runtime tags readable", () => {
  assert.equal(beaconVersionLabel("0.75.0"), "v0.75.0");
  assert.equal(beaconVersionLabel("v0.75.0"), "v0.75.0");
  assert.equal(beaconVersionLabel("latest"), "latest");
});

test("beaconVersionLabel identifies unstamped local builds", () => {
  assert.equal(beaconVersionLabel(""), "local build");
  assert.equal(beaconVersionLabel("  local  "), "local build");
});

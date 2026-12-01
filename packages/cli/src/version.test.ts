import test from "node:test";
import assert from "node:assert/strict";
import { compareVersions, defaultBeaconVersion, cliVersion, isConcreteVersion, isReleaseBuild, normalizeVersion } from "./version.js";

test("isConcreteVersion accepts pinnable x.y.z tags and rejects moving tags", () => {
  for (const ok of ["1.2.3", "0.23.0", "v0.23.0", "1.21", "10.0.0.1"]) {
    assert.equal(isConcreteVersion(ok), true, ok);
  }
  for (const bad of ["latest", "snapshot", "", "main", "v", "1.x", "beta"]) {
    assert.equal(isConcreteVersion(bad), false, bad);
  }
});

test("isReleaseBuild rejects the unstamped source sentinel", () => {
  assert.equal(isReleaseBuild("0.23.0"), true);
  assert.equal(isReleaseBuild("0.0.0"), false);
  assert.equal(isReleaseBuild("latest"), false);
});

test("defaultBeaconVersion is the CLI's own version (never latest)", () => {
  assert.equal(defaultBeaconVersion(), cliVersion());
  assert.notEqual(defaultBeaconVersion().toLowerCase(), "latest");
});

test("compareVersions orders releases and ignores a v prefix", () => {
  assert.ok(compareVersions("0.23.0", "0.22.0") > 0);
  assert.ok(compareVersions("v0.22.0", "0.23.0") < 0);
  assert.equal(compareVersions("1.2.0", "1.2.0"), 0);
  assert.equal(normalizeVersion("v1.2.0"), "1.2.0");
});

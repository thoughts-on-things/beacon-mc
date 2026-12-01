import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { selectVantageRelease, vantageAssetName } from "./vantage-installer.js";
import {
  resolveVantageBin,
  resolveVantageVersion,
  VANTAGE_VERSION,
} from "./vantage-paths.js";

test("derives the managed binary from VANTAGE_HOME unless explicitly overridden", () => {
  assert.equal(resolveVantageBin("/custom/vantage"), join("/custom/vantage", "bin", "vantage"));
  assert.equal(resolveVantageBin("/custom/vantage", "/opt/dev-vantage"), "/opt/dev-vantage");
});

test("an admin preference overrides the environment release channel", () => {
  assert.equal(resolveVantageVersion("0.3.0"), "0.3.0");
  assert.equal(resolveVantageVersion(null), VANTAGE_VERSION);
});

test("maps Node architectures to Vantage Linux release assets", () => {
  assert.equal(vantageAssetName("x64"), "vantage-x86_64-linux.tar.gz");
  assert.equal(vantageAssetName("arm64"), "vantage-aarch64-linux.tar.gz");
  assert.throws(() => vantageAssetName("ia32"), /unsupported/);
});

test("latest skips incomplete releases and requires a GitHub SHA-256 digest", () => {
  const selected = selectVantageRelease(
    [
      release("v0.4.0", [asset("vantage-x86_64-macos.tar.gz")]),
      release("v0.3.1", [asset("vantage-x86_64-linux.tar.gz", null)]),
      release("v0.3.0", [asset("vantage-x86_64-linux.tar.gz")]),
    ],
    "latest",
    "vantage-x86_64-linux.tar.gz",
  );
  assert.equal(selected?.version, "0.3.0");
});

test("an explicit version holds or rolls back the release channel", () => {
  const selected = selectVantageRelease(
    [
      release("v0.4.0", [asset("vantage-x86_64-linux.tar.gz")]),
      release("v0.3.0", [asset("vantage-x86_64-linux.tar.gz")]),
    ],
    "0.3.0",
    "vantage-x86_64-linux.tar.gz",
  );
  assert.equal(selected?.version, "0.3.0");
});

function asset(name: string, digest: string | null = `sha256:${"a".repeat(64)}`) {
  return { name, digest, browser_download_url: `https://example.test/${name}` };
}

function release(tag_name: string, assets: ReturnType<typeof asset>[]) {
  return { tag_name, assets, draft: false, prerelease: false };
}

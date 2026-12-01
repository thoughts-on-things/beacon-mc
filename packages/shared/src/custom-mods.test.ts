import assert from "node:assert/strict";
import { test } from "node:test";

import { parseClientMods } from "./client-pack.js";
import {
  customModSourceId,
  customModSpecSchema,
  matchesAssetPattern,
  pruneCustomModVersions,
  selectReleaseAsset,
  type CustomModVersion,
} from "./custom-mods.js";
import {
  parseServerModsSelection,
  selectionFromEnv,
  serializeServerModsEnv,
  serializeServerModsSelection,
} from "./server-mods-service.js";

test("source specs accept https only, without embedded credentials", () => {
  assert.ok(customModSpecSchema.safeParse({ kind: "url", url: "https://x.dev/a.jar" }).success);
  assert.ok(!customModSpecSchema.safeParse({ kind: "url", url: "http://x.dev/a.jar" }).success);
  assert.ok(
    !customModSpecSchema.safeParse({ kind: "url", url: "https://u:p@x.dev/a.jar" }).success,
  );
  const gh = customModSpecSchema.parse({ kind: "github-release", repo: "me/my-mod" });
  assert.equal(gh.kind === "github-release" && gh.assetPattern, "*.jar");
  assert.ok(!customModSpecSchema.safeParse({ kind: "github-release", repo: "../x" }).success);
});

test("asset patterns are literal globs", () => {
  assert.ok(matchesAssetPattern("my-mod-1.2.0.jar", "my-mod-*.jar"));
  assert.ok(matchesAssetPattern("MY-MOD.JAR", "*.jar"));
  // `.` is literal, not a regex wildcard.
  assert.ok(!matchesAssetPattern("my-modXjar", "my-mod.jar"));
});

test("release asset selection skips auxiliary jars and explains ambiguity", () => {
  const assets = [
    { name: "my-mod-1.0.jar" },
    { name: "my-mod-1.0-sources.jar" },
    { name: "README.md" },
  ];
  const picked = selectReleaseAsset(assets, "*.jar");
  assert.ok("asset" in picked && picked.asset.name === "my-mod-1.0.jar");
  const ambiguous = selectReleaseAsset(
    [{ name: "my-mod-fabric.jar" }, { name: "my-mod-neoforge.jar" }],
    "*.jar",
  );
  assert.ok("error" in ambiguous && /narrower/.test(ambiguous.error));
  assert.ok("error" in selectReleaseAsset(assets, "*.zip"));
});

test("source ids stay inside the selection token alphabet", () => {
  assert.equal(customModSourceId("My Cool Mod!", "A1b2C3d4"), "my-cool-mod-a1b2c3");
  assert.equal(customModSourceId("???", "ff00aa"), "mod-ff00aa");
});

test("custom entries round-trip through the selection and their env bucket", () => {
  const selection = parseServerModsSelection("sodium:abc,custom:my-mod-abc123:0123456789abcdef");
  assert.deepEqual(selection.entries[1], {
    provider: "custom",
    slug: "my-mod-abc123",
    versionId: "0123456789abcdef",
  });
  assert.equal(
    serializeServerModsSelection(selection),
    "sodium:abc,custom:my-mod-abc123:0123456789abcdef",
  );
  const env = serializeServerModsEnv(selection);
  assert.equal(env.MODRINTH_PROJECTS, "sodium:abc");
  assert.equal(env.BEACON_CUSTOM_MODS, "my-mod-abc123:0123456789abcdef");
  assert.deepEqual(selectionFromEnv(env), selection);
});

test("pruning keeps the newest versions plus anything still pinned", () => {
  const versions = Array.from({ length: 14 }, (_, i) => ({
    versionId: i.toString(16).padStart(16, "0"),
  })) as CustomModVersion[];
  const kept = pruneCustomModVersions(versions, new Set([versions[13]!.versionId]));
  assert.equal(kept.length, 11);
  assert.equal(kept.at(-1)!.versionId, versions[13]!.versionId);
});

test("a custom entry can never ride a client pack", () => {
  const mods = parseClientMods(
    JSON.stringify([
      { provider: "custom", slug: "x", versionId: "0123456789abcdef", projectId: "x" },
      { slug: "sodium", versionId: "abc", projectId: "AANobbMI" },
    ]),
  );
  assert.deepEqual(
    mods.map((m) => [m.provider, m.slug]),
    [["modrinth", "sodium"]],
  );
});

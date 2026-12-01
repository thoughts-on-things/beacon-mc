import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildZip } from "../test-support/zip.js";
import { InvalidJarError, inspectJar } from "./custom-mod-jar.js";

function withFile(content: Buffer, fn: (path: string) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "custom-mod-jar-"));
    const path = join(dir, "mod.jar");
    writeFileSync(path, content);
    try {
      await fn(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "reads Fabric metadata, including the minecraft requirement",
  withFile(
    buildZip({
      "com/example/Mod.class": Buffer.alloc(64),
      "fabric.mod.json": JSON.stringify({
        id: "example",
        name: "Example Mod",
        version: "1.2.3",
        description: "Does things.",
        depends: { minecraft: ">=1.21", fabricloader: "*" },
      }),
    }),
    async (path) => {
      const meta = await inspectJar(path);
      assert.equal(meta.modId, "example");
      assert.equal(meta.name, "Example Mod");
      assert.equal(meta.version, "1.2.3");
      assert.deepEqual(meta.loaders, ["fabric"]);
      assert.equal(meta.projectType, "mod");
      assert.equal(meta.minecraftRequirement, ">=1.21");
    },
  ),
);

test(
  "reads plugin.yml as a Bukkit-family plugin, folia when declared",
  withFile(
    buildZip({
      "plugin.yml": "name: MyPlugin\nversion: 2.0\napi-version: '1.21'\nfolia-supported: true\nmain: a.B\n",
    }),
    async (path) => {
      const meta = await inspectJar(path);
      assert.equal(meta.name, "MyPlugin");
      assert.equal(meta.version, "2");
      assert.equal(meta.projectType, "plugin");
      assert.ok(meta.loaders.includes("paper"));
      assert.ok(meta.loaders.includes("folia"));
      assert.equal(meta.minecraftRequirement, "1.21");
    },
  ),
);

test(
  "tells NeoForge from Forge and drops unexpanded placeholders",
  withFile(
    buildZip({
      "META-INF/mods.toml": [
        'modLoader="javafml"',
        "[[mods]]",
        'modId="thing"',
        'version="${file.jarVersion}"',
        'displayName="Thing"',
        "[[dependencies.thing]]",
        'modId="neoforge"',
        'versionRange="[20.4,)"',
        "[[dependencies.thing]]",
        'modId="minecraft"',
        'versionRange="[1.20.4,1.21)"',
      ].join("\n"),
    }),
    async (path) => {
      const meta = await inspectJar(path);
      assert.equal(meta.modId, "thing");
      assert.equal(meta.name, "Thing");
      assert.equal(meta.version, null);
      assert.deepEqual(meta.loaders, ["neoforge"]);
      assert.equal(meta.minecraftRequirement, "[1.20.4,1.21)");
    },
  ),
);

test(
  "a jar without descriptors is valid with unknown loaders",
  withFile(buildZip({ "a/B.class": Buffer.alloc(8) }), async (path) => {
    const meta = await inspectJar(path);
    assert.deepEqual(meta.loaders, []);
    assert.equal(meta.projectType, null);
  }),
);

test(
  "rejects an HTML page served in place of a jar",
  withFile(Buffer.from("<!doctype html><title>Sign in</title>"), async (path) => {
    await assert.rejects(inspectJar(path), InvalidJarError);
  }),
);

import assert from "node:assert/strict";
import { test } from "node:test";

import type { ModProvider, ProviderVersion } from "@beacon/shared/mod-provider";

import { resolveCurseforgeContainerEnv } from "./curseforge-container-env.js";

function version(over: Partial<ProviderVersion> = {}): ProviderVersion {
  return {
    provider: "curseforge",
    versionId: over.versionId ?? "5555",
    projectId: over.projectId ?? "238222",
    name: over.name ?? "jei",
    versionNumber: over.versionNumber ?? "jei-19.5",
    versionType: "release",
    loaders: over.loaders ?? ["fabric"],
    gameVersions: over.gameVersions ?? ["1.21.1"],
    changelog: null,
    files: over.files ?? [
      {
        hashSha1: "a".repeat(40),
        hashSha512: "",
        url: "https://edge.forgecdn.net/files/5555/jei.jar",
        filename: "jei.jar",
        primary: true,
        sizeBytes: 100,
      },
    ],
    dependencies: [],
    publishedAt: "2026-01-01T00:00:00Z",
    downloads: 0,
  };
}

function fakeClient(opts: {
  byId?: Record<string, ProviderVersion>;
  bySlug?: Record<string, ProviderVersion[]>;
}): () => ModProvider {
  const client = {
    id: "curseforge",
    async getVersion(id: string) {
      const found = opts.byId?.[id];
      if (!found) throw new Error(`no file ${id}`);
      return found;
    },
    async listVersions(slug: string) {
      return opts.bySlug?.[slug] ?? [];
    },
  } as unknown as ModProvider;
  return () => client;
}

const noLog = () => {};

test("no CurseForge entries: owned keys are stripped, nothing added", async () => {
  const env = await resolveCurseforgeContainerEnv(
    [
      "TYPE=FABRIC",
      "VERSION=1.21.1",
      "CURSEFORGE_FILES=",
      "MODS=https://stale.example/left-over.jar",
      "PLUGINS=https://stale.example/left-over-too.jar",
    ],
    noLog,
    fakeClient({}),
  );
  assert.deepEqual(env, ["TYPE=FABRIC", "VERSION=1.21.1"]);
});

test("pinned entries on a mod loader resolve into itzg MODS URLs", async () => {
  const env = await resolveCurseforgeContainerEnv(
    ["TYPE=FABRIC", "VERSION=1.21.1", "CURSEFORGE_FILES=jei:5555"],
    noLog,
    fakeClient({ byId: { "5555": version() } }),
  );
  assert.ok(env.includes("MODS=https://edge.forgecdn.net/files/5555/jei.jar"));
  assert.ok(!env.some((e) => e.startsWith("CURSEFORGE_FILES=")));
});

test("a Bukkit-family loader emits PLUGINS instead", async () => {
  const env = await resolveCurseforgeContainerEnv(
    ["TYPE=PAPER", "VERSION=1.21.1", "CURSEFORGE_FILES=some-plugin:7777"],
    noLog,
    fakeClient({
      byId: {
        "7777": version({
          versionId: "7777",
          files: [
            {
              hashSha1: "b".repeat(40),
              hashSha512: "",
              url: "https://edge.forgecdn.net/files/7777/plugin.jar",
              filename: "plugin.jar",
              primary: true,
              sizeBytes: 50,
            },
          ],
        }),
      },
    }),
  );
  assert.ok(env.includes("PLUGINS=https://edge.forgecdn.net/files/7777/plugin.jar"));
  assert.ok(!env.some((e) => e.startsWith("MODS=")));
});

test("an unpinned entry resolves to the newest compatible build", async () => {
  const env = await resolveCurseforgeContainerEnv(
    ["TYPE=FABRIC", "VERSION=1.21.1", "CURSEFORGE_FILES=jei"],
    noLog,
    fakeClient({ bySlug: { jei: [version()] } }),
  );
  assert.ok(env.includes("MODS=https://edge.forgecdn.net/files/5555/jei.jar"));
});

test("an unresolvable pin aborts before anything destructive", async () => {
  await assert.rejects(
    resolveCurseforgeContainerEnv(
      ["TYPE=FABRIC", "VERSION=1.21.1", "CURSEFORGE_FILES=ghost:9999"],
      noLog,
      fakeClient({}),
    ),
    /could not resolve CurseForge mod "ghost"/,
  );
});

test("CurseForge mods on Vanilla refuse loudly", async () => {
  await assert.rejects(
    resolveCurseforgeContainerEnv(
      ["TYPE=VANILLA", "VERSION=1.21.1", "CURSEFORGE_FILES=jei:5555"],
      noLog,
      fakeClient({ byId: { "5555": version() } }),
    ),
    /Vanilla/,
  );
});

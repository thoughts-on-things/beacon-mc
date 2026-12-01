import assert from "node:assert/strict";
import { test } from "node:test";

import { CurseForgeClient } from "@beacon/shared/curseforge-client";
import type {
  ModProviderFetcher,
  ModProviderFetchInit,
} from "@beacon/shared/mod-provider";

// A CurseForge mod as the API returns it (fields we read only).
const CF_MOD = {
  id: 238222,
  classId: 6,
  slug: "jei",
  name: "Just Enough Items",
  summary: "View items and recipes",
  downloadCount: 300000000,
  thumbsUpCount: 1200,
  logo: { thumbnailUrl: "https://media.forgecdn.net/avatars/thumb.png" },
  screenshots: [{ url: "https://media.forgecdn.net/shots/1.png", title: "UI" }],
  authors: [{ name: "mezz" }],
  categories: [{ id: 423, slug: "map-information" }],
  latestFilesIndexes: [
    { gameVersion: "1.21.1", fileId: 5555, modLoader: 4 },
    { gameVersion: "1.20.1", fileId: 4444, modLoader: 1 },
  ],
  dateModified: "2026-05-01T00:00:00Z",
};

const CF_FILE = {
  id: 5555,
  modId: 238222,
  displayName: "jei-1.21.1-fabric-19.5.0.33",
  fileName: "jei-1.21.1-fabric-19.5.0.33.jar",
  releaseType: 2,
  fileDate: "2026-04-20T00:00:00Z",
  fileLength: 1234567,
  downloadCount: 1000,
  downloadUrl: "https://edge.forgecdn.net/files/5555/jei.jar",
  gameVersions: ["1.21.1", "Fabric", "Client", "Server"],
  hashes: [
    { value: "a".repeat(40), algo: 1 },
    { value: "b".repeat(32), algo: 2 },
  ],
  dependencies: [
    { modId: 306612, relationType: 3 },
    { modId: 999, relationType: 2 },
  ],
};

// A file whose author opted out of API distribution: no URL for anyone.
const CF_FILE_OPTED_OUT = {
  ...CF_FILE,
  id: 6666,
  displayName: "jei-newer",
  downloadUrl: null,
};

type Call = { url: string; init: ModProviderFetchInit };

function fakeFetcher(
  routes: (url: string, init: ModProviderFetchInit) => unknown,
): { fetcher: ModProviderFetcher; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: ModProviderFetcher = async (url, init) => {
    calls.push({ url, init });
    const body = routes(url, init);
    return {
      status: body === undefined ? 404 : 200,
      headers: {},
      text: async () => JSON.stringify(body),
    };
  };
  return { fetcher, calls };
}

function client(routes: (url: string, init: ModProviderFetchInit) => unknown) {
  const { fetcher, calls } = fakeFetcher(routes);
  return {
    client: new CurseForgeClient({ apiKey: "test-key", fetcher }),
    calls,
  };
}

test("search targets the right class/loader/sort and normalizes hits", async () => {
  const { client: cf, calls } = client((url) => {
    if (url.includes("/mods/search")) {
      return { data: [CF_MOD], pagination: { totalCount: 1, pageSize: 20, index: 0 } };
    }
    return undefined;
  });

  const result = await cf.searchProjects({
    query: "jei",
    loaders: ["fabric"],
    gameVersions: ["1.21.1"],
    projectTypes: ["mod"],
    sort: "downloads",
  });

  const url = new URL(calls[0]!.url);
  assert.equal(url.searchParams.get("gameId"), "432");
  assert.equal(url.searchParams.get("classId"), "6");
  assert.equal(url.searchParams.get("modLoaderType"), "4"); // fabric
  assert.equal(url.searchParams.get("gameVersion"), "1.21.1");
  assert.equal(url.searchParams.get("sortField"), "6"); // TotalDownloads
  assert.equal(calls[0]!.init.headers["x-api-key"], "test-key");

  assert.equal(result.total, 1);
  const hit = result.hits[0]!;
  assert.equal(hit.provider, "curseforge");
  assert.equal(hit.projectId, "238222");
  assert.equal(hit.slug, "jei");
  assert.equal(hit.projectType, "mod");
  assert.deepEqual(hit.loaders.sort(), ["fabric", "forge"]);
  assert.ok(hit.gameVersions.includes("1.21.1"));
  assert.equal(hit.author, "mezz");
  assert.equal(hit.serverSide, "unknown");
  assert.equal(hit.clientSide, "unknown");
});

test("a Bukkit-family loader facet searches the plugins class", async () => {
  const { client: cf, calls } = client((url) =>
    url.includes("/mods/search") ? { data: [] } : undefined,
  );
  await cf.searchProjects({
    query: "essentials",
    loaders: ["paper", "spigot", "bukkit"],
    projectTypes: ["plugin", "mod"],
  });
  const url = new URL(calls[0]!.url);
  assert.equal(url.searchParams.get("classId"), "5");
  assert.equal(url.searchParams.get("modLoaderType"), null);
});

test("listVersions maps files, splits loader tags, and drops opted-out files", async () => {
  const { client: cf } = client((url) => {
    if (url.includes("/mods/238222/files")) {
      return { data: [CF_FILE, CF_FILE_OPTED_OUT] };
    }
    if (url.endsWith("/mods/238222")) return { data: CF_MOD };
    return undefined;
  });

  const versions = await cf.listVersions("238222", {
    loaders: ["fabric"],
    gameVersions: ["1.21.1"],
  });

  // The opted-out file (downloadUrl null) is not installable by anyone.
  assert.equal(versions.length, 1);
  const v = versions[0]!;
  assert.equal(v.provider, "curseforge");
  assert.equal(v.versionId, "5555");
  assert.equal(v.projectId, "238222");
  assert.equal(v.versionType, "beta");
  assert.deepEqual(v.loaders, ["fabric"]);
  assert.deepEqual(v.gameVersions, ["1.21.1"]); // Client/Server tags dropped
  assert.equal(v.files.length, 1);
  assert.equal(v.files[0]!.hashSha1, "a".repeat(40));
  assert.equal(v.files[0]!.hashSha512, ""); // CurseForge has no sha512
  assert.equal(v.files[0]!.sizeBytes, 1234567);
  assert.deepEqual(v.dependencies, [
    { projectId: "306612", versionId: null, dependencyType: "required" },
    { projectId: "999", versionId: null, dependencyType: "optional" },
  ]);
});

test("getVersion uses the bulk file endpoint (POST, no mod id needed)", async () => {
  const { client: cf, calls } = client((url, init) => {
    if (url.endsWith("/mods/files") && init.method === "POST") {
      return { data: [CF_FILE] };
    }
    return undefined;
  });

  const version = await cf.getVersion("5555");
  assert.equal(version.versionId, "5555");
  assert.equal(calls[0]!.init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0]!.init.body!), { fileIds: [5555] });
});

test("getProject resolves a slug through search and prefers the mod class", async () => {
  const { client: cf, calls } = client((url) => {
    if (url.includes("slug=jei")) {
      return { data: [{ ...CF_MOD, id: 1, classId: 5 }, CF_MOD] };
    }
    return undefined;
  });

  const project = await cf.getProject("jei");
  // Exact slug matches came back in two classes; the mod class wins.
  assert.equal(project.projectId, "238222");
  assert.ok(calls[0]!.url.includes("slug=jei"));
});

test("resolveProjects maps a missing project to null", async () => {
  const { client: cf } = client((url) => {
    if (url.endsWith("/mods/238222")) return { data: CF_MOD };
    return undefined; // 404 for everything else
  });
  const resolved = await cf.resolveProjects(["238222", "999999"]);
  assert.equal(resolved.get("238222")?.slug, "jei");
  assert.equal(resolved.get("999999"), null);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ModrinthClient,
  ModrinthNotFoundError,
  ModrinthRateLimitedError,
  type ModrinthFetchResponse,
  type ModrinthFetcher,
} from "@beacon/shared/modrinth-client";

type RecordedCall = { url: string };

function makeFetcher(
  handler: (url: string) => Promise<{
    status: number;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  }>,
): { fetcher: ModrinthFetcher; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetcher: ModrinthFetcher = async (url) => {
    calls.push({ url });
    const result = await handler(url);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(result.headers ?? {})) {
      headers[k.toLowerCase()] = v;
    }
    const text =
      result.rawBody !== undefined ? result.rawBody : JSON.stringify(result.body ?? {});
    const response: ModrinthFetchResponse = {
      status: result.status,
      headers,
      text: async () => text,
    };
    return response;
  };
  return { fetcher, calls };
}

function searchPayload() {
  return {
    hits: [
      {
        project_id: "swbpUcUL",
        slug: "vantage",
        title: "Vantage",
        description: "A 3D web map",
        project_type: "plugin",
        display_categories: ["paper"],
        categories: ["paper", "spigot"],
        versions: ["1.21.4"],
        icon_url: "https://example.invalid/icon.png",
        server_side: "required",
        client_side: "unsupported",
        downloads: 100000,
        follows: 1500,
        latest_version: "v123",
        date_modified: "2026-04-01T00:00:00Z",
      },
    ],
    total_hits: 1,
    limit: 20,
    offset: 0,
  };
}

function projectPayload() {
  return {
    id: "swbpUcUL",
    slug: "vantage",
    title: "Vantage",
    description: "Live 3D map plugin",
    body: "# Vantage\nReal-time map.",
    project_type: "plugin",
    loaders: ["paper", "spigot"],
    game_versions: ["1.21.4", "1.21.3"],
    categories: ["paper"],
    icon_url: "https://example.invalid/icon.png",
    server_side: "required",
    client_side: "unsupported",
    downloads: 200000,
    followers: 2000,
    versions: ["v100", "v123"],
    updated: "2026-04-10T00:00:00Z",
  };
}

function versionPayload() {
  return {
    id: "v123",
    project_id: "swbpUcUL",
    name: "Vantage 5.0",
    version_number: "5.0",
    version_type: "release",
    loaders: ["paper"],
    game_versions: ["1.21.4"],
    files: [
      {
        url: "https://example.invalid/Vantage-5.0-paper.jar",
        filename: "Vantage-5.0-paper.jar",
        primary: true,
        size: 1024,
        hashes: { sha1: "abc", sha512: "def" },
      },
    ],
    dependencies: [],
    date_published: "2026-04-08T00:00:00Z",
    downloads: 50000,
  };
}

test("searchProjects builds facets and normalizes hits", async () => {
  const { fetcher, calls } = makeFetcher(async () => ({
    status: 200,
    headers: { "x-ratelimit-remaining": "299" },
    body: searchPayload(),
  }));
  const client = new ModrinthClient({ fetcher });
  const result = await client.searchProjects({
    query: "vantage",
    loaders: ["paper", "bukkit"],
    gameVersions: ["1.21.4"],
    serverSide: ["required", "optional"],
  });

  assert.equal(result.hits.length, 1);
  const hit = result.hits[0]!;
  assert.equal(hit.projectId, "swbpUcUL");
  assert.equal(hit.slug, "vantage");
  assert.equal(hit.serverSide, "required");
  assert.equal(hit.latestVersionId, "v123");

  const url = calls[0]!.url;
  assert.ok(url.includes("query=vantage"), `expected query in ${url}`);
  // Facets should encode project_type, loaders, versions, server_side
  const facetsParam = new URL(url).searchParams.get("facets");
  assert.ok(facetsParam, "facets param present");
  const facets = JSON.parse(facetsParam!) as string[][];
  assert.deepEqual(facets[0], ["project_type:plugin"]);
  assert.deepEqual(facets[1], ["categories:paper", "categories:bukkit"]);
  assert.deepEqual(facets[2], ["versions:1.21.4"]);
  assert.deepEqual(facets[3], ["server_side:required", "server_side:optional"]);
});

test("getProject normalizes loaders + sides + body", async () => {
  const { fetcher } = makeFetcher(async () => ({
    status: 200,
    headers: {},
    body: projectPayload(),
  }));
  const client = new ModrinthClient({ fetcher });
  const project = await client.getProject("vantage");
  assert.equal(project.title, "Vantage");
  assert.equal(project.bodyMarkdown, "# Vantage\nReal-time map.");
  assert.deepEqual(project.loaders, ["paper", "spigot"]);
  assert.equal(project.serverSide, "required");
  assert.equal(project.clientSide, "unsupported");
  assert.equal(project.latestVersionId, "v123");
});

test("cachedGet collapses concurrent identical calls and respects TTL", async () => {
  let calls = 0;
  const { fetcher } = makeFetcher(async () => {
    calls += 1;
    return { status: 200, headers: {}, body: projectPayload() };
  });
  let now = 1_000_000;
  const client = new ModrinthClient({
    fetcher,
    cacheTtlMs: 60_000,
    now: () => now,
  });
  const [a, b] = await Promise.all([
    client.getProject("vantage"),
    client.getProject("vantage"),
  ]);
  assert.equal(a.slug, "vantage");
  assert.equal(b.slug, "vantage");
  assert.equal(calls, 1);

  // Inside TTL → still cached.
  now += 30_000;
  await client.getProject("vantage");
  assert.equal(calls, 1);

  // Outside TTL → new request.
  now += 60_001;
  await client.getProject("vantage");
  assert.equal(calls, 2);
});

test("404 surfaces ModrinthNotFoundError and bypasses retries", async () => {
  let calls = 0;
  const { fetcher } = makeFetcher(async () => {
    calls += 1;
    return { status: 404, headers: {}, rawBody: "" };
  });
  const client = new ModrinthClient({ fetcher, maxRetries: 3 });
  await assert.rejects(client.getProject("nope"), (err) => {
    return err instanceof ModrinthNotFoundError;
  });
  // 404 must NOT retry: resource truly missing.
  assert.equal(calls, 1);
});

test("429 retries up to maxRetries then surfaces ModrinthRateLimitedError", async () => {
  let calls = 0;
  let payload: { status: number; headers: Record<string, string>; body?: unknown };
  const handler = async () => {
    calls += 1;
    return payload;
  };
  const { fetcher } = makeFetcher(handler);
  let now = 0;
  const client = new ModrinthClient({
    fetcher,
    maxRetries: 2,
    now: () => now,
  });

  payload = { status: 429, headers: { "retry-after": "0" }, body: {} };
  await assert.rejects(client.getProject("vantage"), (err) => {
    return err instanceof ModrinthRateLimitedError;
  });
  // 1 initial + 2 retries = 3 calls.
  assert.equal(calls, 3);
});

test("rate-limit floor delays subsequent requests until reset", async () => {
  let nowMs = 0;
  let firstHeaders: Record<string, string> = {
    "x-ratelimit-remaining": "5",
    "x-ratelimit-reset": "1",
  };
  let calls = 0;
  const { fetcher } = makeFetcher(async () => {
    calls += 1;
    return { status: 200, headers: firstHeaders, body: projectPayload() };
  });

  const setTimeoutCalls: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((cb: () => void, ms: number) => {
    setTimeoutCalls.push(ms);
    // Fast-forward the clock and run the callback immediately so we can
    // assert without sleeping in tests.
    nowMs += ms;
    return realSetTimeout(cb, 0);
  }) as typeof globalThis.setTimeout;

  try {
    const client = new ModrinthClient({
      fetcher,
      rateLimitFloor: 10,
      now: () => nowMs,
    });
    await client.getProject("vantage");
    // Second call uses a different cache key to bypass the cache.
    firstHeaders = { "x-ratelimit-remaining": "100" };
    await client.getProject("dynmap");

    // The second request had to wait for the 1s reset window.
    assert.ok(
      setTimeoutCalls.some((ms) => ms > 0),
      `expected at least one delaying setTimeout, got ${JSON.stringify(setTimeoutCalls)}`,
    );
    assert.equal(calls, 2);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test("resolveProjects fans out and reports null for missing slugs", async () => {
  const { fetcher } = makeFetcher(async (url) => {
    if (url.includes("/project/ghost")) {
      return { status: 404, headers: {}, rawBody: "" };
    }
    return { status: 200, headers: {}, body: projectPayload() };
  });
  const client = new ModrinthClient({ fetcher });
  const result = await client.resolveProjects(["vantage", "ghost", "vantage"]);
  assert.equal(result.size, 2);
  assert.equal(result.get("vantage")?.slug, "vantage");
  assert.equal(result.get("ghost"), null);
});

test("getVersion normalizes files + dependencies", async () => {
  const { fetcher } = makeFetcher(async () => ({
    status: 200,
    headers: {},
    body: versionPayload(),
  }));
  const client = new ModrinthClient({ fetcher });
  const version = await client.getVersion("v123");
  assert.equal(version.versionType, "release");
  assert.equal(version.files.length, 1);
  assert.equal(version.files[0]!.primary, true);
  assert.equal(version.files[0]!.hashSha1, "abc");
  assert.equal(version.dependencies.length, 0);
});

test("listVersions encodes loader and game-version filters", async () => {
  const { fetcher, calls } = makeFetcher(async () => ({
    status: 200,
    headers: {},
    body: [versionPayload()],
  }));
  const client = new ModrinthClient({ fetcher });
  await client.listVersions("vantage", {
    loaders: ["paper"],
    gameVersions: ["1.21.4"],
  });
  const url = new URL(calls[0]!.url);
  assert.equal(url.searchParams.get("loaders"), '["paper"]');
  assert.equal(url.searchParams.get("game_versions"), '["1.21.4"]');
});

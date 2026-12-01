import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildZip } from "../test-support/zip.js";
import {
  containerJarPath,
  downloadJarToCache,
  sanitizeJarFilename,
  secureFetch,
  type FetchLike,
} from "./custom-mod-fetch.js";

type Call = { url: string; headers: Record<string, string> };

// Routes by URL; records every request's headers.
function fakeFetch(
  routes: Record<string, () => Response>,
  calls: Call[] = [],
): FetchLike {
  return async (input, init) => {
    calls.push({ url: input, headers: { ...(init.headers as Record<string, string>) } });
    const route = routes[input];
    if (!route) return new Response("not found", { status: 404 });
    return route();
  };
}

const JAR = buildZip({
  "fabric.mod.json": JSON.stringify({ id: "x", name: "X", version: "1.0.0" }),
});
const JAR_SHA256 = createHash("sha256").update(JAR).digest("hex");

function tmpCache(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "custom-mod-cache-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the token goes only to its host and never across a redirect", async () => {
  const calls: Call[] = [];
  const fetchImpl = fakeFetch(
    {
      "https://api.github.com/repos/o/r/releases/assets/1": () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://objects.githubusercontent.com/signed?sig=abc" },
        }),
      "https://objects.githubusercontent.com/signed?sig=abc": () => new Response("ok"),
    },
    calls,
  );
  const { response } = await secureFetch("https://api.github.com/repos/o/r/releases/assets/1", {
    credential: { host: "api.github.com", token: "ghp_secret" },
    fetchImpl,
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.headers.authorization, "Bearer ghp_secret");
  assert.equal(calls[1]!.headers.authorization, undefined);
});

test("refuses a redirect to plain http", async () => {
  const fetchImpl = fakeFetch({
    "https://example.com/mod.jar": () =>
      new Response(null, { status: 301, headers: { location: "http://example.com/mod.jar" } }),
  });
  await assert.rejects(
    secureFetch("https://example.com/mod.jar", { credential: null, fetchImpl }),
    /non-https/,
  );
});

test("downloads into a content-addressed cache with hashes and metadata", async () => {
  const { dir, cleanup } = tmpCache();
  try {
    const fetchImpl = fakeFetch({
      "https://example.com/builds/x-1.0.0.jar": () => new Response(JAR),
    });
    const jar = await downloadJarToCache("https://example.com/builds/x-1.0.0.jar", {
      credential: null,
      cacheDir: dir,
      fetchImpl,
    });
    assert.equal(jar.sha256, JAR_SHA256);
    assert.equal(jar.sizeBytes, JAR.length);
    assert.equal(jar.filename, "x-1.0.0.jar");
    assert.equal(jar.metadata.modId, "x");
    assert.ok(existsSync(join(dir, JAR_SHA256, "x-1.0.0.jar")));
    assert.equal(
      containerJarPath(jar.sha256, jar.filename),
      `/data/.beacon/custom-mods/${JAR_SHA256}/x-1.0.0.jar`,
    );
  } finally {
    cleanup();
  }
});

test("discards a download whose hash moved from the pinned one", async () => {
  const { dir, cleanup } = tmpCache();
  try {
    const fetchImpl = fakeFetch({ "https://example.com/x.jar": () => new Response(JAR) });
    await assert.rejects(
      downloadJarToCache("https://example.com/x.jar", {
        credential: null,
        cacheDir: dir,
        fetchImpl,
        expectedSha256: "0".repeat(64),
      }),
      /different bytes/,
    );
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    cleanup();
  }
});

test("enforces the size cap while streaming", async () => {
  const { dir, cleanup } = tmpCache();
  try {
    const fetchImpl = fakeFetch({ "https://example.com/x.jar": () => new Response(JAR) });
    await assert.rejects(
      downloadJarToCache("https://example.com/x.jar", {
        credential: null,
        cacheDir: dir,
        fetchImpl,
        maxBytes: 16,
      }),
      /limit/,
    );
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    cleanup();
  }
});

test("auth failures name the host, never the token or query string", async () => {
  const { dir, cleanup } = tmpCache();
  try {
    const fetchImpl = fakeFetch({
      "https://dl.example.com/x.jar?sig=SECRETSIG": () => new Response("no", { status: 401 }),
    });
    await assert.rejects(
      downloadJarToCache("https://dl.example.com/x.jar?sig=SECRETSIG", {
        credential: { host: "dl.example.com", token: "TOKEN123" },
        cacheDir: dir,
        fetchImpl,
      }),
      (err: Error) =>
        err.message.includes("dl.example.com/x.jar") &&
        !err.message.includes("SECRETSIG") &&
        !err.message.includes("TOKEN123"),
    );
  } finally {
    cleanup();
  }
});

test("sanitizes jar filenames", () => {
  assert.equal(sanitizeJarFilename("/a/b/My Mod (1).jar"), "My_Mod__1_.jar");
  assert.equal(sanitizeJarFilename("../../etc/passwd"), "passwd.jar");
  assert.equal(sanitizeJarFilename(""), "mod.jar");
});

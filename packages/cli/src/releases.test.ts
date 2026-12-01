import test from "node:test";
import assert from "node:assert/strict";
import { atlasBaseUrl, defaultRelease, fetchReleases, type Release } from "./releases.js";

function mockFetch(payload: unknown, ok = true, status = 200) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok,
    status,
    json: async () => payload,
  })) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

test("fetchReleases reads the Atlas feed, keeps concrete versions, sorts newest first", async () => {
  const restore = mockFetch({
    latest: "0.23.0",
    releases: [
      { version: "0.22.0", date: "2026-01-01", body: "old" },
      { version: "0.23.0", date: "2026-02-01", body: "new" },
      { version: "latest", date: "", body: "moving" },
    ],
  });
  try {
    const releases = await fetchReleases();
    assert.deepEqual(releases.map((r) => r.version), ["0.23.0", "0.22.0"]);
    assert.equal(releases[0]?.publishedAt, "2026-02-01");
  } finally {
    restore();
  }
});

test("fetchReleases throws with the Atlas URL on a non-OK response", async () => {
  const restore = mockFetch({}, false, 503);
  try {
    await assert.rejects(fetchReleases(), /Atlas release feed.*503/s);
  } finally {
    restore();
  }
});

test("atlasBaseUrl defaults to beacon-mc.io and honors BEACON_ATLAS_URL", () => {
  const prev = process.env.BEACON_ATLAS_URL;
  try {
    delete process.env.BEACON_ATLAS_URL;
    assert.equal(atlasBaseUrl(), "https://beacon-mc.io");
    process.env.BEACON_ATLAS_URL = "https://atlas.example.com/";
    assert.equal(atlasBaseUrl(), "https://atlas.example.com");
  } finally {
    if (prev != null) process.env.BEACON_ATLAS_URL = prev;
    else delete process.env.BEACON_ATLAS_URL;
  }
});

test("defaultRelease prefers the newest stable, falling back to newest overall", () => {
  const stable: Release = { version: "0.23.0", tag: "0.23.0", name: "x", prerelease: false, publishedAt: null };
  const pre: Release = { version: "0.24.0-rc", tag: "0.24.0-rc", name: "rc", prerelease: true, publishedAt: null };
  assert.equal(defaultRelease([pre, stable])?.version, "0.23.0");
  assert.equal(defaultRelease([pre])?.version, "0.24.0-rc");
  assert.equal(defaultRelease([]), null);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { isVantageArtifact, proxyVantageArtifact } from "./vantage-proxy.js";

test("Vantage proxy admits only protocol-v1 world artifacts", () => {
  for (const path of [
    "manifest.json",
    "terrain.vtexarr",
    "tiles/t.0.0.vtile",
    "tiles/t.-12.42.vtile",
    "tiles/l2.-1.3.vlr",
    "the_nether/manifest.json",
    "the_end/tiles/t.0.0.vtile",
  ]) {
    assert.equal(isVantageArtifact(path), true, path);
  }
  for (const path of [
    "../manifest.json",
    ".well-known/vantage",
    "v1/health",
    "tiles/anything.vtile",
    "tiles/t.0.0.vtile/extra",
    "the_nether/../manifest.json",
    "overworld/manifest.json",
    // The roster is a live location feed for real people. This proxy is the
    // one the public Atlas map reads through, so it never carries one.
    "players.json",
    "the_nether/players.json",
  ]) {
    assert.equal(isVantageArtifact(path), false, path);
  }
});

test("Vantage proxy stays unavailable while the sidecars are down", async () => {
  const response = await proxyVantageArtifact(
    new Request("http://admin-rpc/server/vantage/manifest.json"),
    "manifest.json",
    { enabled: false, worldId: "default", dimensions: [] },
  );
  assert.equal(response.status, 503);
});

test("Vantage proxy 404s a dimension the map isn't serving", async () => {
  // The overworld is up; the nether was never started (or hasn't come up
  // healthy), so its artifacts were never advertised in the world index.
  const response = await proxyVantageArtifact(
    new Request("http://admin-rpc/server/vantage/the_nether/manifest.json"),
    "the_nether/manifest.json",
    {
      enabled: true,
      worldId: "default",
      dimensions: [
        {
          slug: "overworld",
          id: "minecraft:overworld",
          label: "Overworld",
          kind: "overworld",
          port: 8268,
          token: "secret",
        },
      ],
    },
  );
  assert.equal(response.status, 404);
});

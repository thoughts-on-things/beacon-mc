import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isMapStreamArtifact,
  mapStreamDimension,
  mapStreamEndpoint,
  mapStreamEndpoints,
  mapStreamPath,
  mapStreamWorlds,
  MAP_STREAM_DISCOVERY,
  MAP_STREAM_OPENAPI,
} from "./map-stream.js";

test("discovery answers what a Vantage client tests for", () => {
  // The client reads `protocol` and `auth` off this document before it will
  // let a player save a connection; the other two keys are required by the
  // schema. Nothing here may drift without the Servers screen breaking.
  assert.deepEqual(MAP_STREAM_DISCOVERY, {
    protocol: 1,
    api: "/v1",
    openapi: "/v1/openapi.json",
    auth: "bearer",
    name: "Beacon",
    connect: { method: "code", redeem: "pair" },
  });
});

test("discovery's OpenAPI pointer resolves to a document this route serves", () => {
  // Advertising a URL that 404s is worse than not offering the protocol, so
  // the path in discovery and the document's own paths have to agree.
  const advertised = MAP_STREAM_DISCOVERY.openapi;
  assert.equal(advertised, "/v1/openapi.json");
  const paths = Object.keys(MAP_STREAM_OPENAPI.paths);
  assert.ok(paths.includes("/.well-known/vantage"));
  assert.ok(paths.includes("/v1/worlds"));
  for (const path of paths) {
    if (!path.startsWith("/v1/worlds/default/")) continue;
    const artifact = path.slice("/v1/worlds/default/".length);
    // `{tile}` is the template the real allowlist matches concrete names for.
    if (artifact === "tiles/{tile}") continue;
    assert.ok(
      isMapStreamArtifact(artifact),
      `${artifact} is documented but not served`,
    );
  }
});

test("one world list exposes every healthy dimension", () => {
  assert.deepEqual(mapStreamWorlds(["the_end", "overworld"]).worlds, [
    {
      id: "overworld",
      manifest: "/v1/worlds/overworld/manifest.json",
      dimension: {
        id: "minecraft:overworld",
        slug: "overworld",
        label: "Overworld",
        kind: "overworld",
      },
    },
    {
      id: "the_end",
      manifest: "/v1/worlds/the_end/manifest.json",
      dimension: {
        id: "minecraft:the_end",
        slug: "the_end",
        label: "The End",
        kind: "end",
      },
    },
  ]);
});

test("the artifact allowlist is terrain, the roster, and nothing else", () => {
  for (const ok of [
    "manifest.json",
    "players.json",
    "terrain.vtexarr",
    "tiles/t.0.0.vtile",
    "tiles/t.-4.12.vtile",
    "tiles/l2.-1.-1.vlr",
  ]) {
    assert.ok(isMapStreamArtifact(ok), `${ok} should be served`);
  }

  for (const bad of [
    // `world.json` is a Beacon idea across dimensions; a protocol connection
    // is scoped to one by definition.
    "world.json",
    "",
    "../manifest.json",
    "tiles/../manifest.json",
    "tiles/t.0.0.vtile/../../etc/passwd",
    "manifest.json?x=1",
    "Manifest.json",
    "tiles/t.0.vtile",
    "tiles/x.0.0.vtile",
  ]) {
    assert.equal(isMapStreamArtifact(bad), false, `${bad} must not be served`);
  }
});

test("the unified endpoint is one stable address under the origin", () => {
  assert.equal(
    mapStreamEndpoint("https://play.example.com/"),
    "https://play.example.com/map-stream/",
  );
});

test("legacy clients can still use one endpoint per dimension", () => {
  assert.deepEqual(
    mapStreamEndpoints("https://play.example.com/", [
      "overworld",
      "the_nether",
    ]),
    [
      {
        slug: "overworld",
        label: "Overworld",
        url: "https://play.example.com/map-stream/overworld/",
      },
      {
        slug: "the_nether",
        label: "The Nether",
        url: "https://play.example.com/map-stream/the_nether/",
      },
    ],
  );
});

test("endpoints keep Vantage's dimension order whatever order they arrive in", () => {
  assert.deepEqual(
    mapStreamEndpoints("https://play.example.com", [
      "the_end",
      "overworld",
    ]).map((entry) => entry.slug),
    ["overworld", "the_end"],
  );
});

test("the endpoint path ends in a slash, because the client resolves against it", () => {
  // `<endpoint>.well-known/vantage` and `<endpoint>v1/...` are resolved
  // relative to the address, so a missing trailing slash would drop the last
  // path segment and ask the wrong place.
  for (const dimension of ["overworld", "the_nether", "the_end"]) {
    const descriptor = mapStreamDimension(dimension)!;
    assert.ok(mapStreamPath(descriptor).endsWith("/"));
  }
});

test("an unknown dimension slug resolves to nothing", () => {
  assert.equal(mapStreamDimension("nether"), undefined);
  assert.equal(mapStreamDimension("../admin"), undefined);
  assert.equal(mapStreamDimension(""), undefined);
});

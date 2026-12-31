import assert from "node:assert/strict";
import { test } from "node:test";
import { getLoaderById, type ServerLoader } from "@beacon/shared/server-loader";
import { checkLoaderCompat, listLoaderVersions, neoForgeBuildPrefix, type FetchJson } from "./loader-compat.js";

function loader(id: string): ServerLoader {
  const l = getLoaderById(id);
  if (!l) throw new Error(`test setup: no loader ${id}`);
  return l;
}

// A fetcher that returns a fixed body for every URL.
function staticFetch(body: unknown): FetchJson {
  return async () => body;
}

// A fetcher that throws: simulates an unreachable metadata API.
const throwingFetch: FetchJson = async () => {
  throw new Error("network down");
};

test("vanilla is always compatible: no metadata fetch", async () => {
  let called = false;
  const fetchJson: FetchJson = async () => {
    called = true;
    return [];
  };
  const r = await checkLoaderCompat(loader("vanilla"), "26.1.2", { fetchJson });
  assert.equal(r.status, "compatible");
  assert.equal(called, false, "should not hit the network for vanilla");
});

test("an unpinned Minecraft version yields unknown: can't pre-check 'latest'", async () => {
  for (const v of ["", "latest", "LATEST", "snapshot"]) {
    const r = await checkLoaderCompat(loader("fabric"), v, {
      fetchJson: staticFetch([]),
    });
    assert.equal(r.status, "unknown");
  }
});

test("Fabric compatible when the Minecraft version is in the game list", async () => {
  const r = await checkLoaderCompat(loader("fabric"), "26.1.2", {
    fetchJson: staticFetch([
      { version: "26.2-snapshot-1", stable: false },
      { version: "26.1.2", stable: true },
      { version: "26.1.1", stable: true },
    ]),
  });
  assert.equal(r.status, "compatible");
});

test("Fabric incompatible when the Minecraft version is absent", async () => {
  const r = await checkLoaderCompat(loader("fabric"), "26.9.9", {
    fetchJson: staticFetch([{ version: "26.1.2", stable: true }]),
  });
  assert.equal(r.status, "incompatible");
  if (r.status === "incompatible") {
    assert.match(r.reason, /Fabric has no build for Minecraft 26\.9\.9/);
    assert.match(r.reason, /meta\.fabricmc\.net/);
  }
});

test("Quilt uses its own metadata host", async () => {
  const ok = await checkLoaderCompat(loader("quilt"), "26.1.2", {
    fetchJson: staticFetch([{ version: "26.1.2", stable: true }]),
  });
  assert.equal(ok.status, "compatible");

  const bad = await checkLoaderCompat(loader("quilt"), "99.0.0", {
    fetchJson: staticFetch([{ version: "26.1.2", stable: true }]),
  });
  assert.equal(bad.status, "incompatible");
  if (bad.status === "incompatible") {
    assert.match(bad.reason, /meta\.quiltmc\.org/);
  }
});

test("NeoForge incompatible when only pre-release builds exist: the bug we hit", async () => {
  const r = await checkLoaderCompat(loader("neoforge"), "26.1.2", {
    fetchJson: staticFetch({
      isSnapshot: false,
      versions: [
        "21.1.95",
        "26.1.2.0-beta",
        "26.1.2.58-beta",
        "26.1.2.59-beta",
      ],
    }),
  });
  assert.equal(r.status, "incompatible");
  if (r.status === "incompatible") {
    // Names the newest pre-release and explains the stable-only "latest".
    assert.match(r.reason, /pre-release/);
    assert.match(r.reason, /26\.1\.2\.59-beta/);
    assert.match(r.reason, /stable/);
  }
});

test("NeoForge compatible when a stable build exists", async () => {
  const r = await checkLoaderCompat(loader("neoforge"), "26.1.2", {
    fetchJson: staticFetch({
      versions: ["26.1.2.59-beta", "26.1.2.60"],
    }),
  });
  assert.equal(r.status, "compatible");
});

test("NeoForge incompatible when no build matches the Minecraft version", async () => {
  const r = await checkLoaderCompat(loader("neoforge"), "26.5.0", {
    fetchJson: staticFetch({ versions: ["26.1.2.59-beta", "21.1.95"] }),
  });
  assert.equal(r.status, "incompatible");
  if (r.status === "incompatible") {
    assert.match(r.reason, /publishes no build for Minecraft 26\.5\.0/);
  }
});

test("neoForgeBuildPrefix pads a patchless drop to NeoForge's three-part form", () => {
  assert.equal(neoForgeBuildPrefix("26.1.2"), "26.1.2.");
  assert.equal(neoForgeBuildPrefix("26.2"), "26.2.0.");
  assert.equal(neoForgeBuildPrefix("26.3"), "26.3.0.");
  assert.equal(neoForgeBuildPrefix("1.21.1"), null);
  assert.equal(neoForgeBuildPrefix("26.3-rc-1"), null);
  assert.equal(neoForgeBuildPrefix("latest"), null);
});

test("NeoForge doesn't count a patch release's builds for the base drop", async () => {
  // Real shape: Minecraft 26.1 only ever had betas (26.1.0.x-beta), while
  // 26.1.2 has stable builds. A bare "26.1." prefix would bless 26.1.
  const versions = ["26.1.0.18-beta", "26.1.0.19-beta", "26.1.2.111", "26.1.2.112"];
  const base = await checkLoaderCompat(loader("neoforge"), "26.1", {
    fetchJson: staticFetch({ versions }),
  });
  assert.equal(base.status, "incompatible");
  if (base.status === "incompatible") {
    assert.match(base.reason, /26\.1\.0\.19-beta/);
  }
  const patch = await checkLoaderCompat(loader("neoforge"), "26.1.2", {
    fetchJson: staticFetch({ versions }),
  });
  assert.equal(patch.status, "compatible");
});

test("NeoForge matches a patchless drop against its .0 builds", async () => {
  const r = await checkLoaderCompat(loader("neoforge"), "26.2", {
    fetchJson: staticFetch({ versions: ["26.2.0.87", "26.2.0.88", "26.3.0.33-beta"] }),
  });
  assert.equal(r.status, "compatible");
  const beta = await checkLoaderCompat(loader("neoforge"), "26.3", {
    fetchJson: staticFetch({ versions: ["26.2.0.88", "26.3.0.33-beta"] }),
  });
  assert.equal(beta.status, "incompatible");
});

test("NeoForge against a legacy 1.x Minecraft version is unknown: mapping not replicated", async () => {
  let called = false;
  const fetchJson: FetchJson = async () => {
    called = true;
    return { versions: [] };
  };
  const r = await checkLoaderCompat(loader("neoforge"), "1.21.1", { fetchJson });
  assert.equal(r.status, "unknown");
  assert.equal(called, false, "should not fetch for an unmappable version");
});

test("Forge compatible when the promotions object has the version key", async () => {
  const r = await checkLoaderCompat(loader("forge"), "26.1.2", {
    fetchJson: staticFetch({
      homepage: "https://files.minecraftforge.net/",
      promos: { "1.21.4-latest": "x", "26.1.2-latest": "y" },
    }),
  });
  assert.equal(r.status, "compatible");
});

test("Forge incompatible when no promotion key matches", async () => {
  const r = await checkLoaderCompat(loader("forge"), "26.1.2", {
    fetchJson: staticFetch({ promos: { "1.21.4-latest": "x" } }),
  });
  assert.equal(r.status, "incompatible");
  if (r.status === "incompatible") {
    assert.match(r.reason, /Forge has no build for Minecraft 26\.1\.2/);
  }
});

test("an unreachable metadata API yields unknown: never compatible", async () => {
  for (const id of ["fabric", "quilt", "forge", "neoforge"]) {
    const r = await checkLoaderCompat(loader(id), "26.1.2", {
      fetchJson: throwingFetch,
    });
    assert.equal(r.status, "unknown", `${id} should be unknown on fetch error`);
    if (r.status === "unknown") {
      assert.match(r.note, /network down/);
    }
  }
});

test("an unexpected response shape yields unknown: not a false negative", async () => {
  const fabric = await checkLoaderCompat(loader("fabric"), "26.1.2", {
    fetchJson: staticFetch({ not: "an array" }),
  });
  assert.equal(fabric.status, "unknown");

  const neoforge = await checkLoaderCompat(loader("neoforge"), "26.1.2", {
    fetchJson: staticFetch({ versions: "not an array" }),
  });
  assert.equal(neoforge.status, "unknown");

  const forge = await checkLoaderCompat(loader("forge"), "26.1.2", {
    fetchJson: staticFetch({ promos: null }),
  });
  assert.equal(forge.status, "unknown");
});

test("Paper builds are graded by channel", async () => {
  const check = (body: unknown) =>
    checkLoaderCompat(loader("paper"), "26.4.1", { fetchJson: staticFetch(body) });
  assert.equal((await check({ id: 277, channel: "STABLE" })).status, "compatible");
  assert.equal((await check({ id: 94, channel: "BETA" })).status, "prerelease");
  assert.equal((await check(null)).status, "incompatible"); // 404
  assert.equal((await check({})).status, "unknown");
});

test("Purpur versions past the current stable one are pre-releases", async () => {
  const fetchJson = staticFetch({
    metadata: { current: "26.3" },
    versions: ["26.2", "26.3", "26.4.1"],
  });
  const status = async (v: string) =>
    (await checkLoaderCompat(loader("purpur"), v, { fetchJson })).status;
  assert.equal(await status("26.3"), "compatible");
  assert.equal(await status("26.4.1"), "prerelease");
  assert.equal(await status("26.5"), "incompatible");
});

test("listLoaderVersions recommends the newest release with a stable build", async () => {
  const manifest = {
    versions: [
      { id: "27.1-snapshot-1", type: "snapshot" },
      ...["26.4.1", "26.4", "26.3", "26.2"].map((id) => ({ id, type: "release" })),
    ],
  };
  const fetchJson: FetchJson = async (url) => {
    if (url.includes("version_manifest")) return manifest;
    if (url.includes("/26.4.1/")) return { channel: "BETA" };
    if (url.includes("/26.4/")) return null;
    return { channel: "STABLE" };
  };
  const r = await listLoaderVersions(loader("paper"), { fetchJson });
  assert.deepEqual(r.releases, ["26.4.1", "26.4", "26.3", "26.2"]);
  assert.equal(r.recommended, "26.3");
  assert.deepEqual(r.newer.map((n) => n.version), ["26.4.1", "26.4"]);
  assert.match(r.newer[0]!.note, /beta builds/);

  const offline = await listLoaderVersions(loader("paper"), { fetchJson: throwingFetch });
  assert.deepEqual(offline, { releases: [], recommended: null, newer: [] });
});

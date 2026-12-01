import assert from "node:assert/strict";
import { test } from "node:test";

import {
  normalizeLibrary,
  removeEntry,
  sameOrigin,
  sortByRecent,
  upsertEntry,
  type InstalledServer,
} from "./library";

function entry(over: Partial<InstalledServer> = {}): InstalledServer {
  return {
    loadoutId: "lo_a",
    beaconOrigin: "http://localhost:3000",
    name: "Hearthside",
    summary: null,
    loader: "fabric",
    mcVersion: "1.21.1",
    lastPlayedAt: 1000,
    ...over,
  };
}

test("sameOrigin matches scheme+host+port, tolerates slashes, rejects junk", () => {
  assert.equal(sameOrigin("http://localhost:3000", "http://localhost:3000/"), true);
  assert.equal(sameOrigin("https://play.example", "https://play.example/i/lo_x"), true);
  // Different port → different origin.
  assert.equal(sameOrigin("http://localhost:3000", "http://localhost:3100"), false);
  // Different scheme → different origin.
  assert.equal(sameOrigin("http://play.example", "https://play.example"), false);
  assert.equal(sameOrigin(null, "http://x"), false);
  assert.equal(sameOrigin("not a url", "http://x"), false);
});

test("normalizeLibrary keeps valid entries and drops malformed ones", () => {
  const result = normalizeLibrary([
    { loadoutId: "lo_a", beaconOrigin: "http://localhost:3000", name: "A", lastPlayedAt: 5 },
    { loadoutId: "", beaconOrigin: "http://x" }, // empty id
    { beaconOrigin: "http://x" }, // no id
    { loadoutId: "lo_b" }, // no origin
    "garbage",
    null,
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0]!.loadoutId, "lo_a");
  // Missing optional fields are filled with safe defaults.
  assert.equal(result[0]!.summary, null);
  assert.equal(result[0]!.loader, "");
});

test("normalizeLibrary preserves installedHash and a clean disabledMods list", () => {
  const [row] = normalizeLibrary([
    {
      loadoutId: "lo_a",
      beaconOrigin: "http://localhost:3000",
      name: "A",
      lastPlayedAt: 5,
      installedHash: "h1",
      disabledMods: ["iris", "", 7, "iris-shaders"],
    },
  ]);
  assert.equal(row!.installedHash, "h1");
  // Empty / non-string keys are dropped; real keys survive.
  assert.deepEqual(row!.disabledMods, ["iris", "iris-shaders"]);
});

test("normalizeLibrary omits empty/absent installedHash and disabledMods", () => {
  const [row] = normalizeLibrary([
    {
      loadoutId: "lo_a",
      beaconOrigin: "http://localhost:3000",
      name: "A",
      lastPlayedAt: 5,
      installedHash: "",
      disabledMods: [],
    },
  ]);
  assert.equal("installedHash" in row!, false);
  assert.equal("disabledMods" in row!, false);
});

test("normalizeLibrary parses player extraMods and drops malformed ones", () => {
  const [row] = normalizeLibrary([
    {
      loadoutId: "lo_a",
      beaconOrigin: "http://localhost:3000",
      name: "A",
      lastPlayedAt: 5,
      extraMods: [
        {
          slug: "sodium",
          versionId: "v1",
          projectId: "p",
          title: "Sodium",
          fileName: "s.jar",
          downloadUrl: "https://cdn.modrinth.com/s.jar",
          sha1: "a",
          sha512: "b",
          fileSizeBytes: 10,
          required: true,
          reason: "",
        },
        { title: "no slug or version" }, // dropped by parseClientMods
      ],
    },
  ]);
  assert.equal(row!.extraMods?.length, 1);
  assert.equal(row!.extraMods?.[0]?.slug, "sodium");
});

test("normalizeLibrary omits an empty/absent extraMods list", () => {
  const [row] = normalizeLibrary([
    {
      loadoutId: "lo_a",
      beaconOrigin: "http://localhost:3000",
      name: "A",
      lastPlayedAt: 5,
      extraMods: [],
    },
  ]);
  assert.equal("extraMods" in row!, false);
});

test("normalizeLibrary preserves only bounded mod version overrides", () => {
  const [row] = normalizeLibrary([
    {
      loadoutId: "lo_a",
      beaconOrigin: "http://localhost:3000",
      name: "A",
      lastPlayedAt: 5,
      modVersionOverrides: {
        sodium: "v-compatible",
        iris: "loadout",
        empty: "",
        bad: 7,
      },
    },
  ]);
  assert.deepEqual(row!.modVersionOverrides, {
    sodium: "v-compatible",
    iris: "loadout",
  });
});

test("normalizeLibrary returns [] for non-array input", () => {
  assert.deepEqual(normalizeLibrary(null), []);
  assert.deepEqual(normalizeLibrary({ loadoutId: "x" }), []);
});

test("upsertEntry replaces by loadoutId and appends new ones", () => {
  const start = [entry({ loadoutId: "lo_a", lastPlayedAt: 1 })];
  const updated = upsertEntry(start, entry({ loadoutId: "lo_a", lastPlayedAt: 99 }));
  assert.equal(updated.length, 1);
  assert.equal(updated[0]!.lastPlayedAt, 99);

  const added = upsertEntry(updated, entry({ loadoutId: "lo_b" }));
  assert.equal(added.length, 2);
});

test("removeEntry drops only the matching id", () => {
  const start = [entry({ loadoutId: "lo_a" }), entry({ loadoutId: "lo_b" })];
  const after = removeEntry(start, "lo_a");
  assert.deepEqual(after.map((e) => e.loadoutId), ["lo_b"]);
});

test("sortByRecent orders newest first without mutating the input", () => {
  const start = [
    entry({ loadoutId: "lo_a", lastPlayedAt: 100 }),
    entry({ loadoutId: "lo_b", lastPlayedAt: 300 }),
    entry({ loadoutId: "lo_c", lastPlayedAt: 200 }),
  ];
  const sorted = sortByRecent(start);
  assert.deepEqual(sorted.map((e) => e.loadoutId), ["lo_b", "lo_c", "lo_a"]);
  // input untouched
  assert.equal(start[0]!.loadoutId, "lo_a");
});

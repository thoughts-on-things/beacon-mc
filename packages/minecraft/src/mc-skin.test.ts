import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isUuidSeed,
  normalizeUuid,
  resolveSkinUrl,
  SKIN_SEED_RE,
  usernameToUuid,
  uuidToSkinUrl,
} from "./mc-skin.js";

const UUID_DASHED = "91c71e4a-146c-4788-bbb9-39002556a24e";
const UUID_PLAIN = "91c71e4a146c4788bbb939002556a24e";

function texturesValue(skinUrl: string | null): string {
  const payload = skinUrl
    ? { textures: { SKIN: { url: skinUrl } } }
    : { textures: {} };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

/** Minimal fetch stub keyed by URL substring → JSON body (or null = 404). */
function stubFetch(routes: Array<[string, unknown | null]>) {
  const calls: string[] = [];
  const impl = async (url: string) => {
    calls.push(url);
    const hit = routes.find(([frag]) => url.includes(frag));
    const body = hit?.[1];
    if (!hit || body == null) {
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }
    return { ok: true, status: 200, json: async () => body } as Response;
  };
  return Object.assign(impl, { calls });
}

test("normalizeUuid strips dashes and lowercases", () => {
  assert.equal(normalizeUuid(UUID_DASHED.toUpperCase()), UUID_PLAIN);
  assert.equal(normalizeUuid(UUID_PLAIN), UUID_PLAIN);
});

test("isUuidSeed accepts dashed/undashed uuids, rejects usernames", () => {
  assert.ok(isUuidSeed(UUID_DASHED));
  assert.ok(isUuidSeed(UUID_PLAIN));
  assert.ok(!isUuidSeed("beepluis"));
});

test("SKIN_SEED_RE allows usernames and uuids, rejects path tricks", () => {
  assert.ok(SKIN_SEED_RE.test("beepluis"));
  assert.ok(SKIN_SEED_RE.test(UUID_DASHED));
  assert.ok(!SKIN_SEED_RE.test("../etc/passwd"));
  assert.ok(!SKIN_SEED_RE.test("a/b"));
});

test("usernameToUuid returns a normalized uuid, null on miss", async () => {
  const ok = stubFetch([["users/profiles/minecraft/beepluis", { id: UUID_PLAIN }]]);
  assert.equal(await usernameToUuid("beepluis", ok), UUID_PLAIN);

  const miss = stubFetch([]);
  assert.equal(await usernameToUuid("nobody", miss), null);
});

test("uuidToSkinUrl decodes textures and forces https", async () => {
  const f = stubFetch([
    [
      "session/minecraft/profile",
      {
        properties: [
          { name: "textures", value: texturesValue("http://textures.minecraft.net/texture/abc") },
        ],
      },
    ],
  ]);
  assert.equal(
    await uuidToSkinUrl(UUID_DASHED, f),
    "https://textures.minecraft.net/texture/abc",
  );
});

test("uuidToSkinUrl returns null when no SKIN texture present", async () => {
  const f = stubFetch([
    ["session/minecraft/profile", { properties: [{ name: "textures", value: texturesValue(null) }] }],
  ]);
  assert.equal(await uuidToSkinUrl(UUID_PLAIN, f), null);
});

test("uuidToSkinUrl rejects a texture url on an unexpected host (SSRF guard)", async () => {
  const f = stubFetch([
    [
      "session/minecraft/profile",
      {
        properties: [
          { name: "textures", value: texturesValue("https://evil.example.com/texture/abc") },
        ],
      },
    ],
  ]);
  assert.equal(await uuidToSkinUrl(UUID_DASHED, f), null);
});

test("usernameToUuid rejects a malformed id from Mojang", async () => {
  const f = stubFetch([
    ["users/profiles/minecraft/sneaky", { id: "../../etc/passwd" }],
  ]);
  assert.equal(await usernameToUuid("sneaky", f), null);
});

test("resolveSkinUrl: a uuid seed skips the username lookup", async () => {
  const f = stubFetch([
    [
      "session/minecraft/profile",
      { properties: [{ name: "textures", value: texturesValue("http://textures.minecraft.net/texture/xyz") }] },
    ],
  ]);
  const url = await resolveSkinUrl(UUID_DASHED, { fetchImpl: f });
  assert.equal(url, "https://textures.minecraft.net/texture/xyz");
  assert.ok(!f.calls.some((u) => u.includes("api.mojang.com/users")));
});

test("resolveSkinUrl: a username seed resolves name then skin", async () => {
  const f = stubFetch([
    ["users/profiles/minecraft/beepluis", { id: UUID_PLAIN }],
    [
      "session/minecraft/profile",
      { properties: [{ name: "textures", value: texturesValue("http://textures.minecraft.net/texture/def") }] },
    ],
  ]);
  assert.equal(
    await resolveSkinUrl("beepluis", { fetchImpl: f }),
    "https://textures.minecraft.net/texture/def",
  );
  assert.ok(f.calls.some((u) => u.includes("api.mojang.com/users")));
});

test("resolveSkinUrl rejects an unsafe seed without fetching", async () => {
  const f = stubFetch([]);
  assert.equal(await resolveSkinUrl("../x", { fetchImpl: f }), null);
  assert.equal(f.calls.length, 0);
});

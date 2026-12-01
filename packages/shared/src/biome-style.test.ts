import { test } from "node:test";
import assert from "node:assert/strict";

import {
  biomeColor,
  biomeDisplayName,
  biomeLocalId,
  biomeWikiUrl,
  hslToRgb,
} from "./biome-style.js";

test("biomeDisplayName strips namespace and title-cases", () => {
  assert.equal(biomeDisplayName("minecraft:old_growth_pine_taiga"), "Old Growth Pine Taiga");
  assert.equal(biomeDisplayName("plains"), "Plains");
});

test("biomeLocalId lowercases and drops the namespace", () => {
  assert.equal(biomeLocalId("minecraft:Plains"), "plains");
});

test("biomeWikiUrl points at the canonical page", () => {
  assert.equal(biomeWikiUrl("minecraft:plains"), "https://minecraft.wiki/w/Plains");
  assert.equal(
    biomeWikiUrl("minecraft:snowy_slopes"),
    "https://minecraft.wiki/w/Snowy_Slopes",
  );
});

test("hslToRgb hits known anchors", () => {
  assert.deepEqual(hslToRgb(0, 100, 50), [255, 0, 0]);
  assert.deepEqual(hslToRgb(120, 100, 50), [0, 255, 0]);
  assert.deepEqual(hslToRgb(240, 100, 50), [0, 0, 255]);
  assert.deepEqual(hslToRgb(0, 0, 0), [0, 0, 0]);
});

test("biomeColor lands oceans blue and deserts warm", () => {
  const [or, , ob] = biomeColor("minecraft:ocean");
  assert.ok(ob > or, "ocean should be more blue than red");
  const [dr, , db] = biomeColor("minecraft:desert");
  assert.ok(dr > db, "desert should be more red/warm than blue");
});

test("biomeColor is deterministic and stays in range", () => {
  assert.deepEqual(biomeColor("minecraft:plains"), biomeColor("minecraft:plains"));
  for (const id of ["minecraft:badlands", "modded:weird_biome", "minecraft:the_void"]) {
    for (const c of biomeColor(id)) {
      assert.ok(c >= 0 && c <= 255);
    }
  }
});

test("unknown biomes still get a stable distinct hue", () => {
  assert.notDeepEqual(biomeColor("modded:alpha"), biomeColor("modded:beta"));
});

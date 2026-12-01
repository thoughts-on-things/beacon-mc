import assert from "node:assert/strict";
import { test } from "node:test";

import { managedServerMod, MANAGED_SERVER_MODS } from "./managed-mods.js";

test("managedServerMod resolves feature-owned mods case-insensitively", () => {
  const spark = managedServerMod("spark");
  assert.ok(spark);
  assert.equal(spark.manageHref, "/admin/server/performance");

  const voice = managedServerMod("SIMPLE-VOICE-CHAT");
  assert.ok(voice, "lookup is case-insensitive");
  assert.equal(voice.slug, "simple-voice-chat");
  assert.equal(voice.manageHref, "/admin/server/loadouts");
});

test("managedServerMod returns null for a plain operator-managed mod", () => {
  assert.equal(managedServerMod("vantage"), null);
  assert.equal(managedServerMod(""), null);
});

test("every registered managed mod has a manage destination", () => {
  for (const mod of MANAGED_SERVER_MODS) {
    assert.ok(mod.manageHref.startsWith("/"), `${mod.slug} needs a manage href`);
    assert.ok(mod.manageLabel.length > 0, `${mod.slug} needs a manage label`);
  }
});

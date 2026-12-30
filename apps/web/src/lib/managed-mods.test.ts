import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { buildLoadout } from "@beacon/shared/loadouts";
import { SavedMods } from "../app/(admin)/admin/server/mods/saved-mods";
import { ModUpdatesPanel } from "../app/(admin)/admin/server/mods/mod-updates-panel";
import type { ModsTarget, ModsUpdate } from "../app/(admin)/admin/server/mods/types";

const loadout = buildLoadout({
  name: "Survival",
  worldName: "world",
  description: null,
  env: {},
  modsEnv: "chunky:old,curseforge:jei:123",
  modConfig: [{ slug: "chunky", path: "chunky.properties", format: "properties", values: { radius: "128" } }],
  createdByUserId: null,
}, { id: "survival", createdAt: 1, now: 1 });

const target: ModsTarget = {
  loaderId: "fabric", loaderKind: "mod", loaderLabel: "Fabric",
  mcVersion: "26.3", installDir: "mods", loaders: ["fabric"],
};

const update: ModsUpdate = {
  provider: "modrinth", slug: "chunky", title: "Chunky", projectId: "chunky", iconUrl: null,
  fromVersionId: "old", fromVersionNumber: "1.0", fromPublishedAt: null,
  toVersionId: "new", toVersionNumber: "2.0", toVersionType: "release",
  toPublishedAt: "2026-01-01T00:00:00Z", changelog: "New options",
};

test("managed mods show saved pins and config without a catalog or editor", () => {
  const html = renderToStaticMarkup(createElement(SavedMods, { loadout, target, catalog: null }));
  assert.match(html, /chunky/);
  assert.match(html, /CurseForge/);
  assert.match(html, /chunky\.properties/);
  assert.match(html, /128/);
  assert.doesNotMatch(html, /Remove |Change version|Search catalog|<input|Unsaved changes|Apply/);
});

test("available updates are copyable, never staged, on the managed view", () => {
  const html = renderToStaticMarkup(createElement(SavedMods, {
    loadout, target,
    catalog: {
      source: loadout.modsEnv, entries: [], target, updates: [update],
      validation: { ok: true, warnings: [] },
    },
  }));
  assert.match(html, /Updates available/);
  assert.match(html, /Copy pin/);
  assert.match(html, /2\.0/);
  assert.doesNotMatch(html, /Update all|>Update<|staged|Remove |Save|Apply/);
});

test("the editable updates panel still offers individual and bulk staging", () => {
  const html = renderToStaticMarkup(createElement(ModUpdatesPanel, {
    updates: [update], stagedEnv: loadout.modsEnv, noun: { one: "mod", many: "mods" },
    onUpdate: () => {}, onUpdateAll: () => {},
  }));
  assert.match(html, /Update all/);
  assert.match(html, /Update<\/button>/);
  assert.doesNotMatch(html, /Copy pin/);
});

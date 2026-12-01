import assert from "node:assert/strict";
import { test } from "node:test";

import type { ClientModEntry } from "@beacon/shared/client-pack";

import { selectCompatibleVersion } from "./mod-compatibility";

function mod(versionId = "old", versionNumber = "1.0+26.1"): ClientModEntry {
  return {
    provider: "modrinth",
    projectId: "project",
    slug: "example",
    title: "Example",
    iconUrl: null,
    versionId,
    versionNumber,
    fileName: `${versionId}.jar`,
    downloadUrl: `https://cdn.modrinth.com/${versionId}.jar`,
    sha1: "a".repeat(40),
    sha512: "b".repeat(128),
    fileSizeBytes: 10,
    required: true,
    reason: "",
  };
}

function choice(entry: ClientModEntry, publishedAt: string) {
  return {
    entry,
    versionType: "release" as const,
    gameVersions: ["26.2"],
    publishedAt,
  };
}

const base = {
  loader: "fabric",
  mcVersion: "26.2",
} as const;

test("compatible policy repairs a stale Minecraft-specific snapshot", () => {
  const original = mod();
  const compatible = mod("new", "2.0+26.2");
  const selected = selectCompatibleVersion({
    ...base,
    mod: original,
    versions: [choice(compatible, "2026-08-01")],
    policy: "compatible",
  });
  assert.equal(selected.status, "repaired");
  assert.equal(selected.selected?.versionId, "new");
});

test("compatible policy keeps a still-compatible loadout version", () => {
  const original = mod("old-compatible", "1.0+26.2");
  const selected = selectCompatibleVersion({
    ...base,
    mod: original,
    versions: [
      choice(mod("new", "2.0+26.2"), "2026-08-01"),
      choice(original, "2026-07-01"),
    ],
    policy: "compatible",
  });
  assert.equal(selected.status, "current");
  assert.equal(selected.selected, original);
});

test("latest policy and exact pins select their requested compatible build", () => {
  const original = mod("old-compatible", "1.0+26.2");
  const newest = mod("new", "2.0+26.2");
  const versions = [
    choice(newest, "2026-08-01"),
    choice(original, "2026-07-01"),
  ];
  assert.equal(
    selectCompatibleVersion({ ...base, mod: original, versions, policy: "latest" })
      .selected?.versionId,
    "new",
  );
  assert.equal(
    selectCompatibleVersion({
      ...base,
      mod: newest,
      versions,
      policy: "latest",
      override: "old-compatible",
    }).selected?.versionId,
    "old-compatible",
  );
});

test("missing compatible builds and stale exact pins block before Minecraft starts", () => {
  const original = mod();
  assert.equal(
    selectCompatibleVersion({
      ...base,
      mod: original,
      versions: [],
      policy: "compatible",
    }).status,
    "incompatible",
  );
  assert.equal(
    selectCompatibleVersion({
      ...base,
      mod: original,
      versions: [choice(mod("new", "2.0+26.2"), "2026-08-01")],
      policy: "compatible",
      override: "removed-version",
    }).status,
    "incompatible",
  );
});

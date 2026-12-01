import assert from "node:assert/strict";
import { test } from "node:test";

import { planInstance } from "./plan.js";
import type { LocalFile, ResolvedArtifact, ResolvedInstance } from "./types.js";

function instance(artifacts: ResolvedArtifact[]): ResolvedInstance {
  return {
    loadout: { id: "lo_x", name: "X", summary: null },
    minecraft: { version: "1.21.4" },
    versionName: "1.21.4",
    loader: { kind: "fabric", version: "0.16.9" },
    java: { major: 21 },
    artifacts,
    mainClass: "M",
    classpath: [],
    assetIndexId: "0",
    jvmArgs: [],
    gameArgs: [],
  };
}

function mod(name: string, size: number, sha1?: string): ResolvedArtifact {
  return {
    kind: "mod",
    path: `mods/${name}`,
    url: `https://cdn.modrinth.com/${name}`,
    sizeBytes: size,
    sha1,
  };
}

test("fresh install: every artifact downloads", () => {
  const plan = planInstance(instance([mod("a.jar", 10), mod("b.jar", 20)]), []);
  assert.equal(plan.actions.filter((a) => a.kind === "download").length, 2);
  assert.equal(plan.downloadBytes, 30);
  assert.equal(plan.upToDate, false);
});

test("up-to-date by sha1: every artifact is kept", () => {
  const resolved = instance([mod("a.jar", 10, "h1"), mod("b.jar", 20, "h2")]);
  const local: LocalFile[] = [
    { path: "mods/a.jar", sizeBytes: 10, sha1: "h1" },
    { path: "mods/b.jar", sizeBytes: 20, sha1: "h2" },
  ];
  const plan = planInstance(resolved, local);
  assert.equal(plan.actions.every((a) => a.kind === "keep"), true);
  assert.equal(plan.downloadBytes, 0);
  assert.equal(plan.upToDate, true);
});

test("changed sha1 re-downloads even at the same size", () => {
  const resolved = instance([mod("a.jar", 10, "new")]);
  const local: LocalFile[] = [{ path: "mods/a.jar", sizeBytes: 10, sha1: "old" }];
  const plan = planInstance(resolved, local);
  assert.equal(plan.actions[0]?.kind, "download");
});

test("stale mods are removed; the new one downloads", () => {
  const resolved = instance([mod("new.jar", 5, "h")]);
  const local: LocalFile[] = [{ path: "mods/old.jar", sizeBytes: 99, sha1: "x" }];
  const plan = planInstance(resolved, local);
  const kinds = plan.actions.map((a) => a.kind).sort();
  assert.deepEqual(kinds, ["download", "remove"]);
  assert.equal(plan.upToDate, false);
});

test("non-mod orphans are NOT pruned (libraries are shared)", () => {
  const resolved = instance([mod("a.jar", 10, "h")]);
  const local: LocalFile[] = [
    { path: "mods/a.jar", sizeBytes: 10, sha1: "h" },
    { path: "libraries/old-lib.jar", sizeBytes: 100, sha1: "y" },
  ];
  const plan = planInstance(resolved, local);
  assert.equal(plan.actions.some((a) => a.kind === "remove"), false);
  assert.equal(plan.upToDate, true);
});

test("size fallback when no hashes are available on either side", () => {
  const resolved = instance([mod("a.jar", 10), mod("b.jar", 20)]);
  const local: LocalFile[] = [
    { path: "mods/a.jar", sizeBytes: 10 }, // same size -> keep
    { path: "mods/b.jar", sizeBytes: 999 }, // different -> download
  ];
  const plan = planInstance(resolved, local);
  const byPath = new Map(
    plan.actions.flatMap((a) =>
      a.kind === "remove" ? [] : [[a.artifact.path, a.kind]],
    ),
  );
  assert.equal(byPath.get("mods/a.jar"), "keep");
  assert.equal(byPath.get("mods/b.jar"), "download");
});

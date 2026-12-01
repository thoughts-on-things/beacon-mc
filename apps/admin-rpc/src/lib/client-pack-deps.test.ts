import assert from "node:assert/strict";
import { test } from "node:test";

import type { ModrinthVersion } from "@beacon/shared/modrinth-client";

import {
  resolveClientDependencies,
  targetForClientLoader,
} from "./client-pack-deps.js";
import type {
  ServerModDependencySuggestion,
  ServerModResolution,
} from "./server-mod-resolver.js";

function versionWithFile(versionId: string): ModrinthVersion {
  return {
    provider: "modrinth",
    versionId,
    projectId: "p",
    name: versionId,
    versionNumber: "1.0.0",
    versionType: "release",
    loaders: ["neoforge"],
    gameVersions: ["1.21.1"],
    changelog: null,
    files: [
      {
        hashSha1: "sha1",
        hashSha512: "sha512",
        url: "https://cdn.modrinth.com/data/p/versions/x/file.jar",
        filename: "file.jar",
        primary: true,
        sizeBytes: 1234,
      },
    ],
    dependencies: [],
    publishedAt: "2026-01-01T00:00:00Z",
    downloads: 0,
  };
}

function node(
  over: Partial<ServerModDependencySuggestion>,
): ServerModDependencySuggestion {
  return {
    provider: over.provider ?? "modrinth",
    projectId: over.projectId ?? "id",
    slug: over.slug ?? "slug",
    title: over.title ?? "Title",
    iconUrl: over.iconUrl ?? null,
    description: over.description ?? "",
    serverSide: over.serverSide ?? "required",
    clientSide: over.clientSide ?? "required",
    requiredBy: over.requiredBy ?? [],
    resolution: over.resolution ?? "resolved",
    suggestedVersion:
      over.suggestedVersion !== undefined
        ? over.suggestedVersion
        : versionWithFile("v1"),
    inSelection: over.inSelection ?? false,
    conflict: over.conflict ?? null,
  };
}

function resolution(over: Partial<ServerModResolution>): ServerModResolution {
  return {
    entries: over.entries ?? [],
    warnings: over.warnings ?? [],
    dependencies: over.dependencies ?? [],
  };
}

test("resolveClientDependencies proposes a client-side dependency to stage", () => {
  const deps = resolveClientDependencies(
    resolution({
      dependencies: [node({ slug: "fabric-api", clientSide: "required" })],
    }),
    { skipSlugs: new Set() },
  );
  assert.equal(deps.length, 1);
  assert.equal(deps[0]!.slug, "fabric-api");
  assert.equal(deps[0]!.source, "dependency");
  assert.equal(deps[0]!.required, true);
});

test("resolveClientDependencies INCLUDES a loader-required server-only library", () => {
  // Lithostitched is client_side: unsupported, but Tectonic's NeoForge build
  // hard-requires it — the client crashes without the jar. It must ship.
  const deps = resolveClientDependencies(
    resolution({
      dependencies: [
        node({
          slug: "lithostitched",
          title: "Lithostitched",
          clientSide: "unsupported",
          serverSide: "required",
        }),
      ],
    }),
    { skipSlugs: new Set() },
  );
  assert.equal(deps.length, 1);
  assert.equal(deps[0]!.slug, "lithostitched");
  assert.equal(deps[0]!.required, true);
});

test("resolveClientDependencies skips already-staged, skip-set, and unpinnable deps", () => {
  assert.equal(
    resolveClientDependencies(
      resolution({ dependencies: [node({ slug: "fabric-api", inSelection: true })] }),
      { skipSlugs: new Set() },
    ).length,
    0,
  );
  assert.equal(
    resolveClientDependencies(
      resolution({ dependencies: [node({ slug: "fabric-api" })] }),
      { skipSlugs: new Set(["fabric-api"]) },
    ).length,
    0,
  );
  assert.equal(
    resolveClientDependencies(
      resolution({
        dependencies: [
          node({
            slug: "oldlib",
            resolution: "no-compatible-version",
            suggestedVersion: null,
          }),
        ],
      }),
      { skipSlugs: new Set() },
    ).length,
    0,
  );
});

test("targetForClientLoader builds a target from the client loader id", () => {
  const target = targetForClientLoader("neoforge", "1.21.1");
  assert.equal(target.loaderId, "neoforge");
  assert.equal(target.mcVersion, "1.21.1");
  assert.ok(target.loaders.length > 0);
});

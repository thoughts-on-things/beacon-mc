import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ModrinthClient,
  ModrinthProjectSummary,
  ModrinthVersion,
} from "@beacon/shared/modrinth-client";
import type { ModProviderLookup } from "@beacon/shared/server-mods-service";
import { validateLoadoutModSelection } from "./loadout-mod-validation.js";

function fakeProject(over: Partial<ModrinthProjectSummary> = {}): ModrinthProjectSummary {
  return {
    provider: over.provider ?? "modrinth",
    projectId: over.projectId ?? "cobblemon-id",
    slug: over.slug ?? "cobblemon",
    title: over.title ?? "Cobblemon",
    description: over.description ?? "",
    bodyMarkdown: over.bodyMarkdown ?? null,
    projectType: over.projectType ?? "mod",
    loaders: over.loaders ?? ["fabric"],
    gameVersions: over.gameVersions ?? ["1.21.1"],
    categories: over.categories ?? ["adventure"],
    iconUrl: over.iconUrl ?? null,
    featuredImage: over.featuredImage ?? null,
    gallery: over.gallery ?? [],
    author: over.author ?? null,
    license: over.license ?? null,
    serverSide: over.serverSide ?? "required",
    clientSide: over.clientSide ?? "required",
    downloads: over.downloads ?? 100,
    followers: over.followers ?? 10,
    latestVersionId: over.latestVersionId ?? null,
    updatedAt: over.updatedAt ?? "2026-01-01T00:00:00Z",
  };
}

function fakeVersion(over: Partial<ModrinthVersion> = {}): ModrinthVersion {
  return {
    provider: over.provider ?? "modrinth",
    versionId: over.versionId ?? "cobblemon-v1",
    projectId: over.projectId ?? "cobblemon-id",
    name: over.name ?? "Cobblemon 1.7.3",
    versionNumber: over.versionNumber ?? "1.7.3",
    versionType: over.versionType ?? "release",
    loaders: over.loaders ?? ["fabric"],
    gameVersions: over.gameVersions ?? ["1.21.1"],
    changelog: over.changelog ?? null,
    files: over.files ?? [],
    dependencies: over.dependencies ?? [],
    publishedAt: over.publishedAt ?? "2026-01-01T00:00:00Z",
    downloads: over.downloads ?? 0,
  };
}

function fakeClient(
  rows: Record<string, { project: ModrinthProjectSummary; version: ModrinthVersion }>,
): ModrinthClient {
  return {
    id: "modrinth",
    async resolveProjects(idsOrSlugs: readonly string[]) {
      return new Map(
        idsOrSlugs.map((key) => [key, rows[key]?.project ?? null] as const),
      );
    },
    async getVersion(versionId: string) {
      const row = Object.values(rows).find(
        (candidate) => candidate.version.versionId === versionId,
      );
      if (!row) throw new Error(`missing version ${versionId}`);
      return row.version;
    },
  } as unknown as ModrinthClient;
}

// The provider-lookup shape the validation helpers take; every entry in
// these fixtures is Modrinth, so one client serves all ids.
function lookupFor(client: ModrinthClient): ModProviderLookup {
  return () => client;
}

const fabricLoadout = {
  env: { TYPE: "FABRIC", VERSION: "1.21.1" },
  worldName: "world",
};

test("validateLoadoutModSelection flags missing required Modrinth dependencies", async () => {
  const result = await validateLoadoutModSelection(
    lookupFor(fakeClient({
      cobblemon: {
        project: fakeProject(),
        version: fakeVersion({
          dependencies: [
            {
              projectId: "fabric-api-id",
              versionId: null,
              dependencyType: "required",
            },
          ],
        }),
      },
    })),
    {
      ...fabricLoadout,
      modsEnv: "cobblemon:cobblemon-v1",
    },
  );

  const missing = result.warnings.filter(
    (warning) => warning.kind === "missing-dependency",
  );
  assert.equal(missing.length, 1);
  assert.equal(
    missing[0]!.kind === "missing-dependency" &&
      missing[0]!.dependencyProjectId,
    "fabric-api-id",
  );
  assert.equal(result.ok, false);
});

test("validateLoadoutModSelection accepts a selected required dependency", async () => {
  const result = await validateLoadoutModSelection(
    lookupFor(fakeClient({
      cobblemon: {
        project: fakeProject(),
        version: fakeVersion({
          dependencies: [
            {
              projectId: "fabric-api-id",
              versionId: null,
              dependencyType: "required",
            },
          ],
        }),
      },
      "fabric-api": {
        project: fakeProject({
          projectId: "fabric-api-id",
          slug: "fabric-api",
          title: "Fabric API",
        }),
        version: fakeVersion({
          projectId: "fabric-api-id",
          versionId: "fabric-api-v1",
        }),
      },
    })),
    {
      ...fabricLoadout,
      modsEnv: "cobblemon:cobblemon-v1,fabric-api:fabric-api-v1",
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 0);
});

test("validateLoadoutModSelection targets the loadout env instead of live env", async () => {
  const result = await validateLoadoutModSelection(
    lookupFor(fakeClient({
      cobblemon: {
        project: fakeProject(),
        version: fakeVersion(),
      },
    })),
    {
      ...fabricLoadout,
      modsEnv: "cobblemon:cobblemon-v1",
    },
    {
      currentManaged: { TYPE: "PAPER", VERSION: "1.21.4" },
      liveEnv: { TYPE: "PAPER", VERSION: "1.21.4" },
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 0);
});

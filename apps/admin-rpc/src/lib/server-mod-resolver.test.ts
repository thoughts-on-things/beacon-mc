import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ModrinthNotFoundError,
  type ModrinthClient,
  type ModrinthProjectSummary,
  type ModrinthVersion,
} from "@beacon/shared/modrinth-client";
import { getLoaderById } from "@beacon/shared/server-loader";
import type { ServerModTarget } from "@beacon/shared/server-mods-service";

import { resolveServerModSelection } from "./server-mod-resolver.js";

function project(over: Partial<ModrinthProjectSummary> = {}): ModrinthProjectSummary {
  return {
    provider: over.provider ?? "modrinth",
    projectId: over.projectId ?? "id",
    slug: over.slug ?? "slug",
    title: over.title ?? "Title",
    description: over.description ?? "",
    bodyMarkdown: null,
    projectType: over.projectType ?? "mod",
    loaders: over.loaders ?? ["fabric"],
    gameVersions: over.gameVersions ?? ["1.21.1"],
    categories: [],
    iconUrl: over.iconUrl ?? null,
    featuredImage: null,
    gallery: [],
    author: null,
    license: null,
    serverSide: over.serverSide ?? "required",
    clientSide: over.clientSide ?? "optional",
    downloads: 0,
    followers: 0,
    latestVersionId: null,
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

function version(over: Partial<ModrinthVersion> = {}): ModrinthVersion {
  return {
    provider: over.provider ?? "modrinth",
    versionId: over.versionId ?? "v",
    projectId: over.projectId ?? "id",
    name: over.name ?? "v",
    versionNumber: over.versionNumber ?? "1.0.0",
    versionType: over.versionType ?? "release",
    loaders: over.loaders ?? ["fabric"],
    gameVersions: over.gameVersions ?? ["1.21.1"],
    changelog: null,
    files: over.files ?? [],
    dependencies: over.dependencies ?? [],
    publishedAt: over.publishedAt ?? "2026-01-01T00:00:00Z",
    downloads: 0,
  };
}

// Fake Modrinth client backed by lookups. Projects are registered under both
// slug and id so the catalog (slug lookups) and the resolver (id lookups) hit
// the same record. `versionsBySlug` feeds listVersions for unpinned deps.
function fakeClient(opts: {
  projects: ModrinthProjectSummary[];
  versions: ModrinthVersion[];
  versionsBySlug?: Record<string, ModrinthVersion[]>;
}): ModrinthClient {
  const projectByKey = new Map<string, ModrinthProjectSummary>();
  for (const p of opts.projects) {
    projectByKey.set(p.slug, p);
    projectByKey.set(p.projectId, p);
  }
  const versionById = new Map(opts.versions.map((v) => [v.versionId, v]));
  return {
    id: "modrinth",
    async resolveProjects(keys: readonly string[]) {
      return new Map(keys.map((k) => [k, projectByKey.get(k) ?? null] as const));
    },
    async getProject(idOrSlug: string) {
      const found = projectByKey.get(idOrSlug);
      if (!found) throw new ModrinthNotFoundError(idOrSlug);
      return found;
    },
    async getVersion(id: string) {
      const found = versionById.get(id);
      if (!found) throw new ModrinthNotFoundError(id);
      return found;
    },
    async listVersions(slug: string) {
      return opts.versionsBySlug?.[slug] ?? [];
    },
  } as unknown as ModrinthClient;
}

const FABRIC: ServerModTarget = (() => {
  const loader = getLoaderById("fabric")!;
  return {
    mcVersion: "1.21.1",
    loaderId: loader.id,
    loaderLabel: loader.label,
    loaderKind: loader.kind,
    installDir: loader.installDir,
    loaders: loader.facets,
  };
})();

test("resolves a missing required dependency to a pinnable version", async () => {
  const client = fakeClient({
    projects: [
      project({ projectId: "cob-id", slug: "cobblemon", title: "Cobblemon" }),
      project({ projectId: "fa-id", slug: "fabric-api", title: "Fabric API" }),
    ],
    versions: [
      version({
        projectId: "cob-id",
        versionId: "cob-v1",
        dependencies: [
          { projectId: "fa-id", versionId: null, dependencyType: "required" },
        ],
      }),
    ],
    versionsBySlug: {
      "fabric-api": [
        version({ projectId: "fa-id", versionId: "fa-v1", versionNumber: "0.100.0" }),
      ],
    },
  });

  const result = await resolveServerModSelection(() => client, "cobblemon:cob-v1", FABRIC);
  assert.equal(result.dependencies.length, 1);
  const dep = result.dependencies[0]!;
  assert.equal(dep.slug, "fabric-api");
  assert.equal(dep.resolution, "resolved");
  assert.equal(dep.suggestedVersion?.versionId, "fa-v1");
  assert.equal(dep.inSelection, false);
  assert.equal(dep.conflict, null);
  assert.deepEqual(dep.requiredBy, [
    {
      slug: "cobblemon",
      title: "Cobblemon",
      requestedVersionId: null,
      requestedVersionNumber: null,
    },
  ]);
});

test("honours a dependency's pinned version id over picking a best", async () => {
  const client = fakeClient({
    projects: [
      project({ projectId: "cob-id", slug: "cobblemon" }),
      project({ projectId: "fa-id", slug: "fabric-api" }),
    ],
    versions: [
      version({
        projectId: "cob-id",
        versionId: "cob-v1",
        dependencies: [
          { projectId: "fa-id", versionId: "fa-pinned", dependencyType: "required" },
        ],
      }),
      version({ projectId: "fa-id", versionId: "fa-pinned", versionNumber: "0.99.0" }),
    ],
  });

  const result = await resolveServerModSelection(() => client, "cobblemon:cob-v1", FABRIC);
  assert.equal(result.dependencies[0]?.suggestedVersion?.versionId, "fa-pinned");
});

test("flags no-compatible-version when nothing matches the target", async () => {
  const client = fakeClient({
    projects: [
      project({ projectId: "cob-id", slug: "cobblemon" }),
      project({ projectId: "old-id", slug: "oldlib" }),
    ],
    versions: [
      version({
        projectId: "cob-id",
        versionId: "cob-v1",
        dependencies: [
          { projectId: "old-id", versionId: null, dependencyType: "required" },
        ],
      }),
    ],
    versionsBySlug: { oldlib: [] },
  });

  const result = await resolveServerModSelection(() => client, "cobblemon:cob-v1", FABRIC);
  assert.equal(result.dependencies[0]?.resolution, "no-compatible-version");
  assert.equal(result.dependencies[0]?.suggestedVersion, null);
});

test("flags unresolved when the dependency project can't be fetched", async () => {
  const client = fakeClient({
    projects: [project({ projectId: "cob-id", slug: "cobblemon" })],
    versions: [
      version({
        projectId: "cob-id",
        versionId: "cob-v1",
        dependencies: [
          { projectId: "ghost-id", versionId: null, dependencyType: "required" },
        ],
      }),
    ],
  });

  const result = await resolveServerModSelection(() => client, "cobblemon:cob-v1", FABRIC);
  assert.equal(result.dependencies[0]?.resolution, "unresolved");
  assert.equal(result.dependencies[0]?.slug, "ghost-id");
});

test("walks the transitive closure", async () => {
  const client = fakeClient({
    projects: [
      project({ projectId: "a-id", slug: "amod" }),
      project({ projectId: "b-id", slug: "blib" }),
      project({ projectId: "c-id", slug: "clib" }),
    ],
    versions: [
      version({
        projectId: "a-id",
        versionId: "a-v1",
        dependencies: [
          { projectId: "b-id", versionId: null, dependencyType: "required" },
        ],
      }),
    ],
    versionsBySlug: {
      blib: [
        version({
          projectId: "b-id",
          versionId: "b-v1",
          dependencies: [
            { projectId: "c-id", versionId: null, dependencyType: "required" },
          ],
        }),
      ],
      clib: [version({ projectId: "c-id", versionId: "c-v1" })],
    },
  });

  const result = await resolveServerModSelection(() => client, "amod:a-v1", FABRIC);
  const slugs = result.dependencies.map((d) => d.slug).sort();
  assert.deepEqual(slugs, ["blib", "clib"]);
});

test("prefers a target-compatible build over an incompatible pinned dependency", async () => {
  // amod pins fabric-api to a build for the WRONG MC line; a compatible build
  // exists. The resolver must boot the server on the compatible one, not the
  // incompatible pin, and flag the override as a conflict.
  const client = fakeClient({
    projects: [
      project({ projectId: "a-id", slug: "amod", title: "A Mod" }),
      project({ projectId: "fa-id", slug: "fabric-api", title: "Fabric API" }),
    ],
    versions: [
      version({
        projectId: "a-id",
        versionId: "a-v1",
        dependencies: [
          { projectId: "fa-id", versionId: "fa-old", dependencyType: "required" },
        ],
      }),
      // The pinned build only lists an older MC line — incompatible with 1.21.1.
      version({
        projectId: "fa-id",
        versionId: "fa-old",
        versionNumber: "0.80.0",
        gameVersions: ["1.20.1"],
      }),
    ],
    versionsBySlug: {
      "fabric-api": [
        version({
          projectId: "fa-id",
          versionId: "fa-compat",
          versionNumber: "0.100.0",
          gameVersions: ["1.21.1"],
        }),
      ],
    },
  });

  const result = await resolveServerModSelection(() => client, "amod:a-v1", FABRIC);
  const dep = result.dependencies[0]!;
  assert.equal(dep.slug, "fabric-api");
  assert.equal(dep.resolution, "resolved");
  assert.equal(dep.suggestedVersion?.versionId, "fa-compat");
  assert.ok(dep.conflict, "overriding the pinned build is flagged");
});

test("flags an in-selection dependency that disagrees with a requirer's pin", async () => {
  // fabric-api is staged at fa-staged; amod's build demands exactly fa-other.
  const client = fakeClient({
    projects: [
      project({ projectId: "a-id", slug: "amod", title: "A Mod" }),
      project({ projectId: "fa-id", slug: "fabric-api", title: "Fabric API" }),
    ],
    versions: [
      version({
        projectId: "a-id",
        versionId: "a-v1",
        dependencies: [
          { projectId: "fa-id", versionId: "fa-other", dependencyType: "required" },
        ],
      }),
      version({ projectId: "fa-id", versionId: "fa-staged", versionNumber: "0.99.0" }),
    ],
  });

  const result = await resolveServerModSelection(
    () => client,
    "amod:a-v1,fabric-api:fa-staged",
    FABRIC,
  );
  assert.equal(result.dependencies.length, 1);
  const dep = result.dependencies[0]!;
  assert.equal(dep.slug, "fabric-api");
  assert.equal(dep.inSelection, true);
  assert.ok(dep.conflict, "the staged build disagreeing with amod's pin is a conflict");
});

test("does not re-add a dependency already in the selection", async () => {
  const client = fakeClient({
    projects: [
      project({ projectId: "cob-id", slug: "cobblemon", title: "Cobblemon" }),
      project({ projectId: "fa-id", slug: "fabric-api", title: "Fabric API" }),
    ],
    versions: [
      version({
        projectId: "cob-id",
        versionId: "cob-v1",
        dependencies: [
          { projectId: "fa-id", versionId: null, dependencyType: "required" },
        ],
      }),
      version({ projectId: "fa-id", versionId: "fa-v1" }),
    ],
  });

  const result = await resolveServerModSelection(
    () => client,
    "cobblemon:cob-v1,fabric-api:fa-v1",
    FABRIC,
  );
  // fabric-api stays in the graph (so the UI shows the sharing) but is marked
  // in-selection, so the editor never re-stages it.
  assert.equal(result.dependencies.length, 1);
  const dep = result.dependencies[0]!;
  assert.equal(dep.slug, "fabric-api");
  assert.equal(dep.inSelection, true);
  assert.equal(dep.resolution, "resolved");
  assert.equal(dep.suggestedVersion?.versionId, "fa-v1");
  assert.deepEqual(
    dep.requiredBy.map((r) => r.slug),
    ["cobblemon"],
  );
});

test("carries the dependency's clientSide through to the suggestion", async () => {
  const client = fakeClient({
    projects: [
      project({ projectId: "cob-id", slug: "cobblemon" }),
      project({
        projectId: "fa-id",
        slug: "fabric-api",
        serverSide: "required",
        clientSide: "required",
      }),
    ],
    versions: [
      version({
        projectId: "cob-id",
        versionId: "cob-v1",
        dependencies: [
          { projectId: "fa-id", versionId: null, dependencyType: "required" },
        ],
      }),
    ],
    versionsBySlug: {
      "fabric-api": [version({ projectId: "fa-id", versionId: "fa-v1" })],
    },
  });
  const result = await resolveServerModSelection(() => client, "cobblemon:cob-v1", FABRIC);
  assert.equal(result.dependencies[0]?.clientSide, "required");
});

test("does not flag a client-only required dependency as missing on the server", async () => {
  // A worldgen mod "requires" a server-unsupported library (a client-only mod
  // pulled in by a side-agnostic Modrinth edge). On the server there's nothing
  // to satisfy, so it must NOT surface as a missing dependency — and it stays
  // out of the auto-addable set by carrying serverSide: unsupported.
  const client = fakeClient({
    projects: [
      project({ projectId: "w-id", slug: "worldmod" }),
      project({
        projectId: "clientlib-id",
        slug: "clientlib",
        serverSide: "unsupported",
        clientSide: "required",
      }),
    ],
    versions: [
      version({
        projectId: "w-id",
        versionId: "w-v1",
        dependencies: [
          { projectId: "clientlib-id", versionId: null, dependencyType: "required" },
        ],
      }),
    ],
    versionsBySlug: {
      clientlib: [version({ projectId: "clientlib-id", versionId: "cl-v1" })],
    },
  });
  const result = await resolveServerModSelection(() => client, "worldmod:w-v1", FABRIC);
  assert.equal(
    result.warnings.some((w) => w.kind === "missing-dependency"),
    false,
    "a client-only required dependency isn't a missing server dependency",
  );
  const dep = result.dependencies.find((d) => d.slug === "clientlib");
  assert.equal(dep?.serverSide, "unsupported");
});

test("reconciles a shared dependency required by two mods", async () => {
  const client = fakeClient({
    projects: [
      project({ projectId: "a-id", slug: "amod", title: "A Mod" }),
      project({ projectId: "c-id", slug: "cmod", title: "C Mod" }),
      project({ projectId: "fa-id", slug: "fabric-api", title: "Fabric API" }),
    ],
    versions: [
      version({
        projectId: "a-id",
        versionId: "a-v1",
        dependencies: [
          { projectId: "fa-id", versionId: null, dependencyType: "required" },
        ],
      }),
      version({
        projectId: "c-id",
        versionId: "c-v1",
        dependencies: [
          { projectId: "fa-id", versionId: null, dependencyType: "required" },
        ],
      }),
    ],
    versionsBySlug: {
      "fabric-api": [
        version({ projectId: "fa-id", versionId: "fa-v1", versionNumber: "0.100.0" }),
      ],
    },
  });

  const result = await resolveServerModSelection(() => client, "amod:a-v1,cmod:c-v1", FABRIC);
  assert.equal(result.dependencies.length, 1);
  const dep = result.dependencies[0]!;
  assert.equal(dep.slug, "fabric-api");
  assert.equal(dep.conflict, null);
  // Both requirers are kept — that's the whole point of cross-mod reconciliation.
  assert.deepEqual(
    dep.requiredBy.map((r) => r.slug).sort(),
    ["amod", "cmod"],
  );
});

test("flags a conflict when two mods pin different exact dependency versions", async () => {
  const client = fakeClient({
    projects: [
      project({ projectId: "a-id", slug: "amod", title: "A Mod" }),
      project({ projectId: "c-id", slug: "cmod", title: "C Mod" }),
      project({ projectId: "fa-id", slug: "fabric-api", title: "Fabric API" }),
    ],
    versions: [
      version({
        projectId: "a-id",
        versionId: "a-v1",
        dependencies: [
          { projectId: "fa-id", versionId: "fa-old", dependencyType: "required" },
        ],
      }),
      version({
        projectId: "c-id",
        versionId: "c-v1",
        dependencies: [
          { projectId: "fa-id", versionId: "fa-new", dependencyType: "required" },
        ],
      }),
      version({
        projectId: "fa-id",
        versionId: "fa-old",
        versionNumber: "0.90.0",
        publishedAt: "2026-01-01T00:00:00Z",
      }),
      version({
        projectId: "fa-id",
        versionId: "fa-new",
        versionNumber: "0.100.0",
        publishedAt: "2026-03-01T00:00:00Z",
      }),
    ],
  });

  const result = await resolveServerModSelection(() => client, "amod:a-v1,cmod:c-v1", FABRIC);
  assert.equal(result.dependencies.length, 1);
  const dep = result.dependencies[0]!;
  assert.equal(dep.slug, "fabric-api");
  assert.ok(dep.conflict, "the disagreement is flagged as a conflict");
  assert.deepEqual(dep.conflict?.requestedVersionIds.sort(), ["fa-new", "fa-old"]);
  // Reconciliation converges on the newest compatible requested build.
  assert.equal(dep.suggestedVersion?.versionId, "fa-new");
  // Each requirer carries its own requested version + resolved number.
  const bySlug = Object.fromEntries(dep.requiredBy.map((r) => [r.slug, r]));
  assert.equal(bySlug.amod?.requestedVersionNumber, "0.90.0");
  assert.equal(bySlug.cmod?.requestedVersionNumber, "0.100.0");
});

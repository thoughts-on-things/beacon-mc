import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addToSelection,
  collectRequiredDependencies,
  diffSelections,
  loadServerModCatalog,
  parseModrinthProjectsEnv,
  parseServerModsSelection,
  removeFromSelection,
  selectUpgradeVersion,
  selectionFromEnv,
  serializeModrinthProjectsEnv,
  serializeServerModsEnv,
  serializeServerModsSelection,
  serverModKey,
  unsatisfiedRequiredDependencyIds,
  validateSelection,
  type ServerModTarget,
} from "@beacon/shared/server-mods-service";
import { getLoaderById } from "@beacon/shared/server-loader";
import {
  ModrinthClient,
  type ModrinthProjectSummary,
  type ModrinthVersion,
  type ModrinthFetcher,
  type ModrinthFetchResponse,
} from "@beacon/shared/modrinth-client";

function fakeProject(over: Partial<ModrinthProjectSummary> = {}): ModrinthProjectSummary {
  return {
    provider: over.provider ?? "modrinth",
    projectId: over.projectId ?? "swbpUcUL",
    slug: over.slug ?? "vantage",
    title: over.title ?? "Vantage",
    description: over.description ?? "",
    bodyMarkdown: over.bodyMarkdown ?? null,
    projectType: over.projectType ?? "plugin",
    loaders: over.loaders ?? ["paper"],
    gameVersions: over.gameVersions ?? ["1.21.4"],
    categories: over.categories ?? ["paper"],
    iconUrl: over.iconUrl ?? null,
    featuredImage: over.featuredImage ?? null,
    gallery: over.gallery ?? [],
    author: over.author ?? null,
    license: over.license ?? null,
    serverSide: over.serverSide ?? "required",
    clientSide: over.clientSide ?? "unsupported",
    downloads: over.downloads ?? 100,
    followers: over.followers ?? 10,
    latestVersionId: over.latestVersionId ?? null,
    updatedAt: over.updatedAt ?? "2026-01-01T00:00:00Z",
  };
}

function fakeVersion(over: Partial<ModrinthVersion> = {}): ModrinthVersion {
  return {
    provider: over.provider ?? "modrinth",
    versionId: over.versionId ?? "v123",
    projectId: over.projectId ?? "swbpUcUL",
    name: over.name ?? "Vantage 5.0",
    versionNumber: over.versionNumber ?? "5.0",
    versionType: over.versionType ?? "release",
    loaders: over.loaders ?? ["paper"],
    gameVersions: over.gameVersions ?? ["1.21.4"],
    changelog: over.changelog ?? null,
    files: over.files ?? [],
    dependencies: over.dependencies ?? [],
    publishedAt: over.publishedAt ?? "2026-01-01T00:00:00Z",
    downloads: over.downloads ?? 0,
  };
}

// Builds a ServerModTarget for a loader id straight from the registry,
// so the test fixture stays in sync with the loader facets.
function targetFor(loaderId: string, mcVersion = "1.21.4"): ServerModTarget {
  const loader = getLoaderById(loaderId)!;
  return {
    mcVersion,
    loaderId: loader.id,
    loaderLabel: loader.label,
    loaderKind: loader.kind,
    installDir: loader.installDir,
    loaders: loader.facets,
  };
}

const PAPER_TARGET: ServerModTarget = targetFor("paper");

test("parseModrinthProjectsEnv handles slug-only, slug:version, dedupe, and whitespace", () => {
  const parsed = parseModrinthProjectsEnv(
    " vantage , dynmap:v9.1-stable , vantage:vDifferent ,, ",
  );
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(parsed.entries[0], {
    provider: "modrinth",
    slug: "vantage",
    versionId: null,
  });
  assert.deepEqual(parsed.entries[1], {
    provider: "modrinth",
    slug: "dynmap",
    versionId: "v9.1-stable",
  });
});

test("parseModrinthProjectsEnv rejects malformed entries", () => {
  // Spaces inside an entry, special chars, leading colon: all rejected.
  const parsed = parseModrinthProjectsEnv(" bad entry , !!! , :no-slug , ok-mod");
  assert.deepEqual(parsed.entries, [
    { provider: "modrinth", slug: "ok-mod", versionId: null },
  ]);
});

test("parseModrinthProjectsEnv tolerates empty/null", () => {
  assert.deepEqual(parseModrinthProjectsEnv("").entries, []);
  assert.deepEqual(parseModrinthProjectsEnv(null).entries, []);
  assert.deepEqual(parseModrinthProjectsEnv(undefined).entries, []);
});

test("serialize round-trips a pinned selection", () => {
  const env = "vantage:v100,dynmap:v9";
  const parsed = parseModrinthProjectsEnv(env);
  assert.equal(serializeModrinthProjectsEnv(parsed), env);
});

test("serialize drops empty version segment for unpinned legacy entries", () => {
  const parsed = parseModrinthProjectsEnv("vantage,dynmap:v9");
  assert.equal(serializeModrinthProjectsEnv(parsed), "vantage,dynmap:v9");
});

test("provider-prefixed tokens parse, and a two-segment prefix wins over slug:version", () => {
  const parsed = parseServerModsSelection(
    "vantage:v100,curseforge:jei:5555,curseforge:worldedit",
  );
  assert.deepEqual(parsed.entries, [
    { provider: "modrinth", slug: "vantage", versionId: "v100" },
    { provider: "curseforge", slug: "jei", versionId: "5555" },
    // `curseforge:worldedit` is a CurseForge entry, not a Modrinth
    // project called "curseforge" pinned at "worldedit".
    { provider: "curseforge", slug: "worldedit", versionId: null },
  ]);
});

test("the selection string is byte-stable for Modrinth-only rows and prefixes the rest", () => {
  const legacy = "vantage:v100,dynmap:v9";
  assert.equal(
    serializeServerModsSelection(parseServerModsSelection(legacy)),
    legacy,
  );
  const mixed = "vantage:v100,curseforge:jei:5555";
  assert.equal(
    serializeServerModsSelection(parseServerModsSelection(mixed)),
    mixed,
  );
});

test("the same slug on two providers is two entries, not a duplicate", () => {
  const parsed = parseServerModsSelection("sodium:v1,curseforge:sodium:9");
  assert.equal(parsed.entries.length, 2);
  assert.notEqual(
    serverModKey(parsed.entries[0]!),
    serverModKey(parsed.entries[1]!),
  );
});

test("serializeServerModsEnv splits buckets and always writes every key", () => {
  const selection = parseServerModsSelection("vantage:v100,curseforge:jei:5555");
  assert.deepEqual(serializeServerModsEnv(selection), {
    MODRINTH_PROJECTS: "vantage:v100",
    CURSEFORGE_FILES: "jei:5555",
    BEACON_CUSTOM_MODS: "",
  });
  // An all-Modrinth selection still clears the other buckets.
  assert.deepEqual(serializeServerModsEnv(parseServerModsSelection("vantage")), {
    MODRINTH_PROJECTS: "vantage",
    CURSEFORGE_FILES: "",
    BEACON_CUSTOM_MODS: "",
  });
});

test("selectionFromEnv reassembles both buckets with bare tokens per provider", () => {
  const selection = selectionFromEnv({
    MODRINTH_PROJECTS: "vantage:v100",
    CURSEFORGE_FILES: "jei:5555,worldedit",
  });
  assert.deepEqual(selection.entries, [
    { provider: "modrinth", slug: "vantage", versionId: "v100" },
    { provider: "curseforge", slug: "jei", versionId: "5555" },
    { provider: "curseforge", slug: "worldedit", versionId: null },
  ]);
  assert.equal(
    serializeServerModsSelection(selection),
    "vantage:v100,curseforge:jei:5555,curseforge:worldedit",
  );
});

test("addToSelection replaces by slug (case-insensitive) and appends new ones", () => {
  const base = parseModrinthProjectsEnv("vantage:v100");
  const updated = addToSelection(base, {
    provider: "modrinth",
    slug: "Vantage",
    versionId: "v200",
  });
  assert.equal(updated.entries.length, 1);
  assert.equal(updated.entries[0]!.versionId, "v200");

  const added = addToSelection(updated, {
    provider: "modrinth",
    slug: "dynmap",
    versionId: "v9",
  });
  assert.equal(added.entries.length, 2);
  assert.equal(added.entries[1]!.slug, "dynmap");
});

test("removeFromSelection removes by slug (case-insensitive)", () => {
  const base = parseModrinthProjectsEnv("vantage:v100,dynmap:v9");
  const updated = removeFromSelection(base, "VANTAGE");
  assert.equal(updated.entries.length, 1);
  assert.equal(updated.entries[0]!.slug, "dynmap");
});

test("diffSelections reports added, removed, and changed", () => {
  const previous = parseModrinthProjectsEnv("vantage:v100,dynmap:v9");
  const next = parseModrinthProjectsEnv("vantage:v200,worldedit:v1");
  const diff = diffSelections(previous, next);
  assert.deepEqual(
    diff.added.map((e) => e.slug),
    ["worldedit"],
  );
  assert.deepEqual(
    diff.removed.map((e) => e.slug),
    ["dynmap"],
  );
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0]!.previous.versionId, "v100");
  assert.equal(diff.changed[0]!.next.versionId, "v200");
});

test("validateSelection flags unresolved, unpinned, loader-mismatch, version-mismatch", () => {
  const selection = parseModrinthProjectsEnv("vantage:v123,oldmod,fabriconly:fv1,ghost:gv1");

  const resolved = new Map<
    string,
    { project: ModrinthProjectSummary | null; version: ModrinthVersion | null }
  >([
    ["modrinth:vantage", { project: fakeProject(), version: fakeVersion() }],
    [
      "modrinth:oldmod",
      {
        project: fakeProject({ slug: "oldmod", gameVersions: ["1.18.2"] }),
        version: null,
      },
    ],
    [
      "modrinth:fabriconly",
      {
        project: fakeProject({ slug: "fabriconly", loaders: ["fabric"] }),
        version: fakeVersion({ loaders: ["fabric"], versionId: "fv1" }),
      },
    ],
    ["modrinth:ghost", { project: null, version: null }],
  ]);

  const result = validateSelection(selection, resolved, PAPER_TARGET);
  const kinds = result.warnings.map((w) => w.kind);
  assert.ok(kinds.includes("unpinned"), "oldmod is unpinned");
  assert.ok(kinds.includes("loader-mismatch"), "fabriconly is fabric, target is paper");
  assert.ok(kinds.includes("version-mismatch"), "oldmod lacks 1.21.4");
  assert.ok(kinds.includes("unresolved"), "ghost not found on Modrinth");
  assert.equal(result.ok, false);
});

test("validateSelection accepts a clean pinned + compatible selection", () => {
  const selection = parseModrinthProjectsEnv("vantage:v123");
  const resolved = new Map([
    ["modrinth:vantage", { project: fakeProject(), version: fakeVersion() }],
  ]);
  const result = validateSelection(selection, resolved, PAPER_TARGET);
  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 0);
});

test("validateSelection unpinned-only is still ok=true (warning, not error)", () => {
  const selection = parseModrinthProjectsEnv("vantage");
  const resolved = new Map([
    ["modrinth:vantage", { project: fakeProject(), version: null }],
  ]);
  const result = validateSelection(selection, resolved, PAPER_TARGET);
  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0]!.kind, "unpinned");
});

test("validateSelection flags a required dependency missing from the selection", () => {
  const selection = parseModrinthProjectsEnv("vantage:v123");
  const resolved = new Map([
    [
      "modrinth:vantage",
      {
        project: fakeProject(),
        version: fakeVersion({
          dependencies: [
            // fabric-api: required, not in the selection.
            { projectId: "P7dR8mSH", versionId: null, dependencyType: "required" },
            // An optional dependency must not flag.
            { projectId: "optDep", versionId: null, dependencyType: "optional" },
          ],
        }),
      },
    ],
  ]);
  const result = validateSelection(selection, resolved, targetFor("fabric"));
  const missing = result.warnings.filter(
    (w) => w.kind === "missing-dependency",
  );
  assert.equal(missing.length, 1, "only the required dep flags");
  assert.equal(
    missing[0]!.kind === "missing-dependency" &&
      missing[0]!.dependencyProjectId,
    "P7dR8mSH",
  );
  assert.equal(result.ok, false);
});

test("validateSelection accepts a required dependency that is in the selection", () => {
  const selection = parseModrinthProjectsEnv("vantage:v123,fabric-api:fav1");
  const resolved = new Map([
    [
      "modrinth:vantage",
      {
        project: fakeProject(),
        version: fakeVersion({
          dependencies: [
            { projectId: "P7dR8mSH", versionId: null, dependencyType: "required" },
          ],
        }),
      },
    ],
    [
      "modrinth:fabric-api",
      {
        project: fakeProject({ slug: "fabric-api", projectId: "P7dR8mSH" }),
        version: fakeVersion({ projectId: "P7dR8mSH", versionId: "fav1" }),
      },
    ],
  ]);
  const result = validateSelection(selection, resolved, PAPER_TARGET);
  assert.equal(
    result.warnings.some((w) => w.kind === "missing-dependency"),
    false,
  );
});

test("loadServerModCatalog enriches entries with project + version", async () => {
  const fetcher: ModrinthFetcher = async (url) => {
    const response: ModrinthFetchResponse = {
      status: 200,
      headers: {},
      text: async () => {
        if (url.includes("/version/v123")) {
          return JSON.stringify({
            id: "v123",
            project_id: "swbpUcUL",
            name: "Vantage 5.0",
            version_number: "5.0",
            version_type: "release",
            loaders: ["paper"],
            game_versions: ["1.21.4"],
          });
        }
        if (url.includes("/project/vantage")) {
          return JSON.stringify({
            id: "swbpUcUL",
            slug: "vantage",
            title: "Vantage",
            project_type: "plugin",
            loaders: ["paper"],
            game_versions: ["1.21.4"],
            server_side: "required",
            client_side: "unsupported",
            versions: ["v100", "v123"],
          });
        }
        if (url.includes("/project/ghost")) {
          return "";
        }
        return "{}";
      },
    };
    if (url.includes("/project/ghost")) {
      return { ...response, status: 404 };
    }
    return response;
  };

  const client = new ModrinthClient({ fetcher });
  const catalog = await loadServerModCatalog(() => client, "vantage:v123,ghost");
  assert.equal(catalog.entries.length, 2);
  const vantage = catalog.entries[0]!;
  assert.equal(vantage.project?.slug, "vantage");
  assert.equal(vantage.version?.versionId, "v123");
  const ghost = catalog.entries[1]!;
  assert.equal(ghost.project, null);
});

test("collectRequiredDependencies dedupes by project and merges requirers", () => {
  const deps = collectRequiredDependencies(
    [
      {
        slug: "cobblemon",
        version: fakeVersion({
          dependencies: [
            { projectId: "fa-id", versionId: null, dependencyType: "required" },
            // optional + missing-id refs are ignored.
            { projectId: "opt-id", versionId: null, dependencyType: "optional" },
            { projectId: null, versionId: null, dependencyType: "required" },
          ],
        }),
      },
      {
        slug: "another",
        version: fakeVersion({
          dependencies: [
            // same project, pinned — the requirer is merged and the pin kept.
            { projectId: "fa-id", versionId: "fa-pin", dependencyType: "required" },
          ],
        }),
      },
      // A null version contributes nothing.
      { slug: "unresolved", version: null },
    ],
    new Set<string>(),
  );

  assert.equal(deps.length, 1);
  assert.equal(deps[0]!.projectId, "fa-id");
  // Every requirer is kept with the version it pinned (no "first pin wins"):
  // cobblemon floats, another pins fa-pin — both survive for reconciliation.
  assert.deepEqual(
    [...deps[0]!.requiredBy].sort((a, b) => a.slug.localeCompare(b.slug)),
    [
      { slug: "another", versionId: "fa-pin" },
      { slug: "cobblemon", versionId: null },
    ],
  );
});

test("validateSelection flags a version conflict when two mods pin a dependency differently", () => {
  // amod needs fabric-api@fa-old, cmod needs fabric-api@fa-new. One jar wins.
  const selection = parseModrinthProjectsEnv("amod:av1,cmod:cv1");
  const resolved = new Map([
    [
      "modrinth:amod",
      {
        project: fakeProject({ slug: "amod", projectId: "a-id" }),
        version: fakeVersion({
          projectId: "a-id",
          versionId: "av1",
          dependencies: [
            { projectId: "fa-id", versionId: "fa-old", dependencyType: "required" },
          ],
        }),
      },
    ],
    [
      "modrinth:cmod",
      {
        project: fakeProject({ slug: "cmod", projectId: "c-id" }),
        version: fakeVersion({
          projectId: "c-id",
          versionId: "cv1",
          dependencies: [
            { projectId: "fa-id", versionId: "fa-new", dependencyType: "required" },
          ],
        }),
      },
    ],
  ]);
  const result = validateSelection(selection, resolved, PAPER_TARGET);
  const conflict = result.warnings.find(
    (w) => w.kind === "dependency-version-conflict",
  );
  assert.ok(conflict, "the disagreement is flagged");
  assert.equal(
    conflict?.kind === "dependency-version-conflict" &&
      conflict.dependencyProjectId,
    "fa-id",
  );
  assert.deepEqual(
    conflict?.kind === "dependency-version-conflict" &&
      [...conflict.requestedVersionIds].sort(),
    ["fa-new", "fa-old"],
  );
  assert.equal(result.ok, false);
});

test("validateSelection flags a staged dependency that disagrees with a requirer's pin", () => {
  // fabric-api is staged at fa-staged, but amod's build needs exactly fa-old.
  const selection = parseModrinthProjectsEnv("amod:av1,fabric-api:fa-staged");
  const resolved = new Map([
    [
      "modrinth:amod",
      {
        project: fakeProject({ slug: "amod", projectId: "a-id" }),
        version: fakeVersion({
          projectId: "a-id",
          versionId: "av1",
          dependencies: [
            { projectId: "fa-id", versionId: "fa-old", dependencyType: "required" },
          ],
        }),
      },
    ],
    [
      "modrinth:fabric-api",
      {
        project: fakeProject({ slug: "fabric-api", projectId: "fa-id" }),
        version: fakeVersion({ projectId: "fa-id", versionId: "fa-staged" }),
      },
    ],
  ]);
  const result = validateSelection(selection, resolved, PAPER_TARGET);
  assert.ok(
    result.warnings.some((w) => w.kind === "dependency-version-conflict"),
    "staged build disagreeing with a requirer's exact pin is a conflict",
  );
});

test("dependency-version-conflict blames only the mods that pinned a version", () => {
  // fabric-api staged at fa-staged; amod pins fa-old (disagrees), bmod floats.
  const selection = parseModrinthProjectsEnv("amod:av1,bmod:bv1,fabric-api:fa-staged");
  const resolved = new Map([
    [
      "modrinth:amod",
      {
        project: fakeProject({ slug: "amod", projectId: "a-id" }),
        version: fakeVersion({
          projectId: "a-id",
          versionId: "av1",
          dependencies: [
            { projectId: "fa-id", versionId: "fa-old", dependencyType: "required" },
          ],
        }),
      },
    ],
    [
      "modrinth:bmod",
      {
        project: fakeProject({ slug: "bmod", projectId: "b-id" }),
        version: fakeVersion({
          projectId: "b-id",
          versionId: "bv1",
          dependencies: [
            // floats — no exact pin, so bmod can't be a conflict culprit.
            { projectId: "fa-id", versionId: null, dependencyType: "required" },
          ],
        }),
      },
    ],
    [
      "modrinth:fabric-api",
      {
        project: fakeProject({ slug: "fabric-api", projectId: "fa-id" }),
        version: fakeVersion({ projectId: "fa-id", versionId: "fa-staged" }),
      },
    ],
  ]);
  const result = validateSelection(selection, resolved, PAPER_TARGET);
  const conflict = result.warnings.find(
    (w) => w.kind === "dependency-version-conflict",
  );
  assert.ok(conflict);
  assert.deepEqual(
    conflict?.kind === "dependency-version-conflict" && conflict.requiredBy,
    ["amod"],
  );
});

test("validateSelection accepts a shared dependency everyone agrees on", () => {
  const selection = parseModrinthProjectsEnv("amod:av1,cmod:cv1,fabric-api:fa1");
  const sharedDep = {
    projectId: "fa-id",
    versionId: null,
    dependencyType: "required" as const,
  };
  const resolved = new Map([
    [
      "modrinth:amod",
      {
        project: fakeProject({ slug: "amod", projectId: "a-id" }),
        version: fakeVersion({ projectId: "a-id", versionId: "av1", dependencies: [sharedDep] }),
      },
    ],
    [
      "modrinth:cmod",
      {
        project: fakeProject({ slug: "cmod", projectId: "c-id" }),
        version: fakeVersion({ projectId: "c-id", versionId: "cv1", dependencies: [sharedDep] }),
      },
    ],
    [
      "modrinth:fabric-api",
      {
        project: fakeProject({ slug: "fabric-api", projectId: "fa-id" }),
        version: fakeVersion({ projectId: "fa-id", versionId: "fa1" }),
      },
    ],
  ]);
  const result = validateSelection(selection, resolved, PAPER_TARGET);
  assert.equal(
    result.warnings.some((w) => w.kind === "dependency-version-conflict"),
    false,
  );
  assert.equal(result.ok, true);
});

test("selectUpgradeVersion picks the newest superseding release", () => {
  const pinned = fakeVersion({
    versionId: "old",
    versionNumber: "1.0.0",
    publishedAt: "2026-01-01T00:00:00Z",
  });
  const candidates = [
    pinned,
    fakeVersion({
      versionId: "mid",
      versionNumber: "1.1.0",
      publishedAt: "2026-02-01T00:00:00Z",
    }),
    fakeVersion({
      versionId: "new",
      versionNumber: "2.0.0",
      publishedAt: "2026-03-01T00:00:00Z",
    }),
  ];
  assert.equal(selectUpgradeVersion(pinned, candidates)?.versionId, "new");
});

test("selectUpgradeVersion returns null when the pin is already newest", () => {
  const pinned = fakeVersion({
    versionId: "new",
    publishedAt: "2026-03-01T00:00:00Z",
  });
  const candidates = [
    pinned,
    fakeVersion({ versionId: "old", publishedAt: "2026-01-01T00:00:00Z" }),
  ];
  assert.equal(selectUpgradeVersion(pinned, candidates), null);
});

test("selectUpgradeVersion won't downgrade stability (release stays on release)", () => {
  const pinned = fakeVersion({
    versionId: "rel",
    versionType: "release",
    publishedAt: "2026-01-01T00:00:00Z",
  });
  const candidates = [
    pinned,
    fakeVersion({
      versionId: "beta",
      versionType: "beta",
      publishedAt: "2026-05-01T00:00:00Z",
    }),
  ];
  assert.equal(selectUpgradeVersion(pinned, candidates), null);
});

test("selectUpgradeVersion can't upgrade an unpinned entry", () => {
  assert.equal(selectUpgradeVersion(null, [fakeVersion()]), null);
});

test("validateSelection ignores a client-only (server-unsupported) missing dependency", () => {
  // A worldgen mod requires a server-only library (server_side: unsupported,
  // e.g. Lithostitched) that isn't staged. Naively that reads as a missing
  // server dependency; with the side hint it's correctly ignored — the
  // side-agnostic Modrinth edge isn't a server requirement.
  const selection = parseModrinthProjectsEnv("worldmod:wv1");
  const resolved = new Map([
    [
      "modrinth:worldmod",
      {
        project: fakeProject({ slug: "worldmod", projectId: "w-id" }),
        version: fakeVersion({
          projectId: "w-id",
          versionId: "wv1",
          dependencies: [
            { projectId: "serverlib", versionId: null, dependencyType: "required" },
          ],
        }),
      },
    ],
  ]);
  const naive = validateSelection(selection, resolved, targetFor("fabric"));
  assert.ok(
    naive.warnings.some((w) => w.kind === "missing-dependency"),
    "without the hint it reads as a missing dependency",
  );
  const aware = validateSelection(selection, resolved, targetFor("fabric"), {
    serverUnsupportedDependencyIds: new Set(["serverlib"]),
  });
  assert.equal(
    aware.warnings.some((w) => w.kind === "missing-dependency"),
    false,
    "the server-only dependency is not flagged missing",
  );
});

test("validateSelection ignores a conflict over a client-only dependency", () => {
  // Two mods pin different builds of a client-only library. On the server
  // there's no jar to reconcile, so the side-agnostic disagreement is moot.
  const selection = parseModrinthProjectsEnv("amod:av1,cmod:cv1");
  const resolved = new Map([
    [
      "modrinth:amod",
      {
        project: fakeProject({ slug: "amod", projectId: "a-id" }),
        version: fakeVersion({
          projectId: "a-id",
          versionId: "av1",
          dependencies: [
            { projectId: "clib", versionId: "c-old", dependencyType: "required" },
          ],
        }),
      },
    ],
    [
      "modrinth:cmod",
      {
        project: fakeProject({ slug: "cmod", projectId: "c-id" }),
        version: fakeVersion({
          projectId: "c-id",
          versionId: "cv1",
          dependencies: [
            { projectId: "clib", versionId: "c-new", dependencyType: "required" },
          ],
        }),
      },
    ],
  ]);
  const aware = validateSelection(selection, resolved, targetFor("fabric"), {
    serverUnsupportedDependencyIds: new Set(["clib"]),
  });
  assert.equal(
    aware.warnings.some((w) => w.kind === "dependency-version-conflict"),
    false,
  );
});

test("unsatisfiedRequiredDependencyIds lists only required deps not in the selection", () => {
  const selection = parseModrinthProjectsEnv("amod:av1,fabric-api:fav1");
  const resolved = new Map([
    [
      "modrinth:amod",
      {
        project: fakeProject({ slug: "amod", projectId: "a-id" }),
        version: fakeVersion({
          projectId: "a-id",
          versionId: "av1",
          dependencies: [
            // fabric-api: required AND in the selection → satisfied.
            { projectId: "P7dR8mSH", versionId: null, dependencyType: "required" },
            // missinglib: required, not in the selection → reported.
            { projectId: "missinglib", versionId: null, dependencyType: "required" },
            // optional refs never count.
            { projectId: "optlib", versionId: null, dependencyType: "optional" },
          ],
        }),
      },
    ],
    [
      "modrinth:fabric-api",
      {
        project: fakeProject({ slug: "fabric-api", projectId: "P7dR8mSH" }),
        version: fakeVersion({ projectId: "P7dR8mSH", versionId: "fav1" }),
      },
    ],
  ]);
  assert.deepEqual(unsatisfiedRequiredDependencyIds(selection, resolved), [
    "missinglib",
  ]);
});

test("collectRequiredDependencies skips already-satisfied project ids", () => {
  const deps = collectRequiredDependencies(
    [
      {
        slug: "cobblemon",
        version: fakeVersion({
          dependencies: [
            { projectId: "fa-id", versionId: null, dependencyType: "required" },
          ],
        }),
      },
    ],
    new Set(["fa-id"]),
  );
  assert.deepEqual(deps, []);
});

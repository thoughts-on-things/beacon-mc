// Server-mod selection resolver. Given a selection string and a target
// (loader + MC version), this enriches every entry with live provider
// metadata, validates compatibility, and walks the *required-dependency
// closure* — building a reconciled dependency graph: every shared dependency
// keeps each requirer's pin, converges on a single version, and flags a
// conflict when two mods demand different exact builds of the same project.
//
// A selection can mix providers. Dependency edges name project ids in ONE
// provider's namespace, so the walk runs per provider group against that
// group's client and the graphs merge afterwards; entries whose provider
// is unconfigured (CurseForge without a key) resolve to null and surface
// as "unresolved" instead of failing the whole request.
//
// This is what lets the editor auto-select dependencies "we're sure about"
// (`resolution: "resolved"`) while surfacing the ones we can't confidently pin
// (`no-compatible-version` / `unresolved`) and the ones the operator must
// reconcile (`conflict`). It's the read side; nothing here mutates server state.

import type {
  ModProvider,
  ModProviderId,
  ProjectSide,
  ProviderProjectSummary,
  ProviderVersion,
} from "@beacon/shared/mod-provider";
import {
  collectRequiredDependencies,
  loadServerModCatalog,
  parseServerModsSelection,
  reconcileDependencyVersion,
  requestedVersionIds,
  serverModKey,
  validateSelection,
  type DependencyRequirer,
  type ModProviderLookup,
  type RequiredDependencyRef,
  type ServerModCatalogEntry,
  type ServerModTarget,
  type ServerModWarning,
} from "@beacon/shared/server-mods-service";

// How we resolved a dependency's version:
//   - "resolved":             found the project AND a version to pin (or it's
//                             already in the selection) → safe to converge.
//   - "no-compatible-version": found the project but no version matching the
//                             target loader/MC → surfaced for a manual pick.
//   - "unresolved":           couldn't fetch the project (deleted / yanked /
//                             provider unreachable) → surfaced by id.
export type DependencyResolution =
  | "resolved"
  | "no-compatible-version"
  | "unresolved";

// One mod that requires a dependency, resolved to a display title and the
// exact build (if any) it pins — so the reconciliation UI can show
// "Mod A wants 1.0, Mod C wants 2.0".
export type DependencyRequirerInfo = {
  slug: string;
  title: string;
  requestedVersionId: string | null;
  requestedVersionNumber: string | null;
};

export type ServerModDependencySuggestion = {
  // The provider whose namespace `projectId`/version ids live in — the
  // client the resolve walk ran against.
  provider: ModProviderId;
  projectId: string;
  slug: string;
  title: string;
  iconUrl: string | null;
  description: string;
  serverSide: ProjectSide;
  // The dependency's own client-side classification. A `client_side:
  // unsupported` dependency (e.g. a server worldgen library like Lithostitched)
  // is a server requirement that the client pack must NOT carry; the symmetric
  // `serverSide` says the same for the server. Consumers filter by the side
  // they're building for.
  clientSide: ProjectSide;
  // Every mod that requires this project, with its pin. Length > 1 ⇒ shared.
  requiredBy: DependencyRequirerInfo[];
  resolution: DependencyResolution;
  // The version the editor should converge on. Null unless we found one.
  suggestedVersion: ProviderVersion | null;
  // The dependency is already an explicit/auto-added entry in the selection.
  inSelection: boolean;
  // Non-null when the requirers disagree on an exact version: `requestedVersionIds`
  // are the distinct builds asked for; `suggestedVersion` is the one we picked.
  conflict: { requestedVersionIds: string[] } | null;
};

export type ServerModResolution = {
  entries: ServerModCatalogEntry[];
  warnings: ServerModWarning[];
  // The reconciled dependency graph: shared deps already in the selection plus
  // the missing ones the walk proposes, every node carrying its requirers.
  dependencies: ServerModDependencySuggestion[];
};

// Cap the closure walk: a pathological graph (cyclic refs, a mod pulling a
// huge tree) must not fan out unbounded provider calls on a single keystroke.
// Six rounds is far deeper than any real plugin/mod dependency chain.
const MAX_DEPENDENCY_ROUNDS = 6;

export async function resolveServerModSelection(
  getClient: ModProviderLookup,
  modsEnv: string,
  target: ServerModTarget,
): Promise<ServerModResolution> {
  const selection = parseServerModsSelection(modsEnv);
  const catalog = await loadServerModCatalog(getClient, modsEnv);
  const resolved = new Map(
    catalog.entries.map(
      (e) =>
        [serverModKey(e.entry), { project: e.project, version: e.version }] as const,
    ),
  );

  // Group the catalog per provider and walk each group's dependency graph
  // against its own client. Groups whose provider is unconfigured
  // contribute no graph — their entries already resolved to null above.
  const groups = new Map<ModProviderId, ServerModCatalogEntry[]>();
  for (const entry of catalog.entries) {
    const list = groups.get(entry.entry.provider) ?? [];
    list.push(entry);
    groups.set(entry.entry.provider, list);
  }

  const nodes: ServerModDependencySuggestion[] = [];
  const serverUnsupportedDependencyIds = new Set<string>();
  for (const [provider, entries] of groups) {
    let client: ModProvider;
    try {
      client = getClient(provider);
    } catch {
      continue;
    }
    const graph = await resolveProviderGraph(client, entries, target);
    nodes.push(...graph.nodes);
    for (const id of graph.serverUnsupportedIds) {
      serverUnsupportedDependencyIds.add(id);
    }
  }

  // Validate AFTER the walk so the missing-dependency / conflict checks can
  // skip client-only dependencies (a side-agnostic dependency edge to a
  // `server_side: unsupported` project is not a server requirement).
  const { warnings } = validateSelection(selection, resolved, target, {
    serverUnsupportedDependencyIds,
  });

  return {
    entries: catalog.entries,
    warnings,
    dependencies: nodes,
  };
}

// The dependency graph for ONE provider's slice of the selection: shared
// deps already staged, plus the missing-required closure walk.
async function resolveProviderGraph(
  client: ModProvider,
  entries: readonly ServerModCatalogEntry[],
  target: ServerModTarget,
): Promise<{
  nodes: ServerModDependencySuggestion[];
  serverUnsupportedIds: Set<string>;
}> {
  // slug → display title, seeded from the selection and grown as the walk
  // resolves dependency projects (a transitive requirer is itself a dep).
  const titleBySlug = new Map<string, string>();
  // versionId → version number, captured whenever we fetch an exact build, so
  // a requirer's pin renders as a number, not a raw id.
  const versionNumberById = new Map<string, string>();
  for (const e of entries) {
    titleBySlug.set(e.entry.slug.toLowerCase(), e.project?.title ?? e.entry.slug);
    if (e.version) versionNumberById.set(e.version.versionId, e.version.versionNumber);
  }

  // projectId → projectSummary, for the selection's resolved entries: lets the
  // in-selection graph nodes carry icon/title/side without a re-fetch.
  const selectionProjectById = new Map<string, ProviderProjectSummary>();
  for (const e of entries) {
    if (e.project) selectionProjectById.set(e.project.projectId, e.project);
  }
  // projectId → the selection slug + staged version that provides it. `pinnedId`
  // is the raw env version id (what the operator pinned), used for the conflict
  // check so it matches `validateSelection` even when that build is yanked and
  // the resolved `version` came back null.
  const stagedByProjectId = new Map<
    string,
    { slug: string; pinnedId: string | null; version: ProviderVersion | null }
  >();
  for (const e of entries) {
    if (e.project) {
      stagedByProjectId.set(e.project.projectId, {
        slug: e.entry.slug,
        pinnedId: e.entry.versionId,
        version: e.version,
      });
    }
  }

  // ---- Part 1: shared dependencies already in the selection ----
  // Every project a selection entry resolves to that another entry requires.
  // These aren't "missing" (no auto-add), but they belong in the graph so the
  // UI shows the sharing — and a conflict surfaces when a requirer's exact pin
  // disagrees with the staged build.
  const requirersByProjectId = collectDirectRequirers(entries);
  const nodes = new Map<string, ServerModDependencySuggestion>();
  for (const [projectId, requirers] of requirersByProjectId) {
    const staged = stagedByProjectId.get(projectId);
    if (!staged) continue; // not in selection → handled by the missing walk
    const project = selectionProjectById.get(projectId) ?? null;
    const ownSlug = staged.slug.toLowerCase();
    const others = requirers.filter((r) => r.slug.toLowerCase() !== ownSlug);
    if (others.length === 0) continue; // required only by itself / nobody
    const rec = reconcileDependencyVersion(others, staged.pinnedId);
    nodes.set(projectId, {
      provider: client.id,
      projectId,
      slug: project?.slug ?? staged.slug,
      title: project?.title ?? staged.slug,
      iconUrl: project?.iconUrl ?? null,
      description: project?.description ?? "",
      serverSide: project?.serverSide ?? "unknown",
      clientSide: project?.clientSide ?? "unknown",
      requiredBy: others.map((r) =>
        requirerInfo(r, titleBySlug, versionNumberById),
      ),
      resolution: "resolved",
      suggestedVersion: staged.version,
      inSelection: true,
      conflict: rec.conflict
        ? { requestedVersionIds: rec.requestedVersionIds }
        : null,
    });
  }

  // ---- Part 2: missing required dependencies (the closure walk) ----
  // Project ids already accounted for (in selection or already a graph node).
  const satisfied = new Set<string>(stagedByProjectId.keys());
  for (const id of nodes.keys()) satisfied.add(id);

  let frontier = coalesceRefs(
    collectRequiredDependencies(
      entries.map((e) => ({ slug: e.entry.slug, version: e.version })),
      satisfied,
    ),
  );

  for (
    let round = 0;
    round < MAX_DEPENDENCY_ROUNDS && frontier.length > 0;
    round += 1
  ) {
    const next: RequiredDependencyRef[] = [];
    for (const dep of frontier) {
      const already = nodes.get(dep.projectId);
      if (already) {
        mergeRequirers(already, dep.requiredBy, titleBySlug, versionNumberById);
        continue;
      }
      // Mark satisfied before resolving so a failed lookup isn't retried and a
      // diamond dependency isn't fetched twice.
      satisfied.add(dep.projectId);
      const node = await resolveDependency(
        client,
        dep,
        target,
        titleBySlug,
        versionNumberById,
      );
      nodes.set(dep.projectId, node);
      // A resolved dependency can itself pull required deps (transitive): queue
      // them for the next round, attributed to this dependency's slug.
      if (node.suggestedVersion) {
        titleBySlug.set(node.slug.toLowerCase(), node.title);
        next.push(
          ...collectRequiredDependencies(
            [{ slug: node.slug, version: node.suggestedVersion }],
            satisfied,
          ),
        );
      }
    }
    // Coalesce so a dependency pulled by two parents in the same round is
    // resolved once with BOTH requirers — that's what lets the reconciliation
    // see a transitive version disagreement instead of missing it.
    frontier = coalesceRefs(next);
  }

  // Every project the walk — or this provider's selection slice — resolved
  // to a server-unsupported mod. The validator uses the set to skip
  // side-agnostic edges that aren't real server requirements.
  const serverUnsupportedIds = new Set<string>();
  for (const project of selectionProjectById.values()) {
    if (project.serverSide === "unsupported") {
      serverUnsupportedIds.add(project.projectId);
    }
  }
  for (const node of nodes.values()) {
    if (node.serverSide === "unsupported") {
      serverUnsupportedIds.add(node.projectId);
    }
  }

  return { nodes: [...nodes.values()], serverUnsupportedIds };
}

// projectId → the selection slugs that require it (direct edges only), each
// with the exact version it pinned.
function collectDirectRequirers(
  entries: readonly ServerModCatalogEntry[],
): Map<string, DependencyRequirer[]> {
  const byProjectId = new Map<string, DependencyRequirer[]>();
  for (const e of entries) {
    for (const dep of e.version?.dependencies ?? []) {
      if (dep.dependencyType !== "required" || !dep.projectId) continue;
      const list = byProjectId.get(dep.projectId) ?? [];
      if (!list.some((r) => r.slug.toLowerCase() === e.entry.slug.toLowerCase())) {
        list.push({ slug: e.entry.slug, versionId: dep.versionId });
      }
      byProjectId.set(dep.projectId, list);
    }
  }
  return byProjectId;
}

function requirerInfo(
  requirer: DependencyRequirer,
  titleBySlug: Map<string, string>,
  versionNumberById: Map<string, string>,
): DependencyRequirerInfo {
  return {
    slug: requirer.slug,
    title: titleBySlug.get(requirer.slug.toLowerCase()) ?? requirer.slug,
    requestedVersionId: requirer.versionId,
    requestedVersionNumber: requirer.versionId
      ? versionNumberById.get(requirer.versionId) ?? null
      : null,
  };
}

// Merge `refs` that name the same project into one, unioning their requirers,
// so a dependency two parents pull in the same round is resolved once with the
// full requirer set — the precondition for seeing a transitive conflict.
function coalesceRefs(refs: RequiredDependencyRef[]): RequiredDependencyRef[] {
  const byId = new Map<string, RequiredDependencyRef>();
  for (const ref of refs) {
    const existing = byId.get(ref.projectId);
    if (existing) {
      for (const r of ref.requiredBy) {
        if (
          !existing.requiredBy.some(
            (e) => e.slug.toLowerCase() === r.slug.toLowerCase(),
          )
        ) {
          existing.requiredBy.push(r);
        }
      }
    } else {
      byId.set(ref.projectId, {
        projectId: ref.projectId,
        requiredBy: [...ref.requiredBy],
      });
    }
  }
  return [...byId.values()];
}

function mergeRequirers(
  node: ServerModDependencySuggestion,
  requirers: readonly DependencyRequirer[],
  titleBySlug: Map<string, string>,
  versionNumberById: Map<string, string>,
): void {
  for (const r of requirers) {
    if (!node.requiredBy.some((e) => e.slug.toLowerCase() === r.slug.toLowerCase())) {
      node.requiredBy.push(requirerInfo(r, titleBySlug, versionNumberById));
    }
  }
  // A requirer discovered after the node was first resolved (a cross-round
  // diamond) can introduce a disagreement: re-derive the conflict against the
  // version we settled on so it isn't silently dropped.
  node.conflict = conflictFor(node.requiredBy, node.suggestedVersion);
}

// The conflict overlay for a node, computed against the version it converged
// on. Null when the dependency couldn't be pinned (a conflict over a version
// that won't install is moot — the node is already surfaced as unresolvable).
function conflictFor(
  requiredBy: readonly DependencyRequirerInfo[],
  version: ProviderVersion | null,
): ServerModDependencySuggestion["conflict"] {
  if (!version) return null;
  const rec = reconcileDependencyVersion(
    requiredBy.map((r) => ({ slug: r.slug, versionId: r.requestedVersionId })),
    version.versionId,
  );
  return rec.conflict ? { requestedVersionIds: rec.requestedVersionIds } : null;
}

async function resolveDependency(
  client: ModProvider,
  dep: RequiredDependencyRef,
  target: ServerModTarget,
  titleBySlug: Map<string, string>,
  versionNumberById: Map<string, string>,
): Promise<ServerModDependencySuggestion> {
  let project: ProviderProjectSummary | null = null;
  try {
    project = await client.getProject(dep.projectId);
  } catch {
    project = null;
  }

  if (!project) {
    return {
      provider: client.id,
      projectId: dep.projectId,
      slug: dep.projectId,
      title: dep.projectId,
      iconUrl: null,
      description: "",
      serverSide: "unknown",
      clientSide: "unknown",
      requiredBy: dep.requiredBy.map((r) =>
        requirerInfo(r, titleBySlug, versionNumberById),
      ),
      resolution: "unresolved",
      suggestedVersion: null,
      inSelection: false,
      conflict: null,
    };
  }

  // Reconcile the requirers' pins into one version. Fetch every exact build a
  // requirer named (so the UI can show its number) and prefer a requested
  // build that fits the target; otherwise fall back to the newest compatible
  // build upstream so the server still boots, and only then to an
  // incompatible pin as a last resort (it carries a mismatch warning once
  // staged). A bare float just takes the best compatible build.
  let version: ProviderVersion | null = null;
  const requestedExact = requestedVersionIds(dep.requiredBy);
  if (requestedExact.length > 0) {
    const fetched = await Promise.all(
      requestedExact.map((id) =>
        client.getVersion(id).then(
          (v) => v,
          () => null,
        ),
      ),
    );
    const existing = fetched.filter((v): v is ProviderVersion => v !== null);
    for (const v of existing) versionNumberById.set(v.versionId, v.versionNumber);
    version = pickNewest(existing.filter((v) => matchesTarget(v, target)));
    if (!version) version = await bestCompatible(client, project.slug, target);
    if (!version) version = pickNewest(existing);
  } else {
    version = await bestCompatible(client, project.slug, target);
  }

  titleBySlug.set(project.slug.toLowerCase(), project.title);
  // Rebuild requirer infos now the exact-pin numbers have been learned.
  const requiredBy = dep.requiredBy.map((r) =>
    requirerInfo(r, titleBySlug, versionNumberById),
  );
  return {
    provider: client.id,
    projectId: project.projectId,
    slug: project.slug,
    title: project.title,
    iconUrl: project.iconUrl,
    description: project.description,
    serverSide: project.serverSide,
    clientSide: project.clientSide,
    requiredBy,
    resolution: version ? "resolved" : "no-compatible-version",
    suggestedVersion: version,
    inSelection: false,
    conflict: conflictFor(requiredBy, version),
  };
}

async function bestCompatible(
  client: ModProvider,
  slug: string,
  target: ServerModTarget,
): Promise<ProviderVersion | null> {
  try {
    const versions = await client.listVersions(slug, {
      loaders: target.loaders,
      gameVersions: [target.mcVersion],
    });
    return pickBestVersion(versions);
  } catch {
    return null;
  }
}

function matchesTarget(version: ProviderVersion, target: ServerModTarget): boolean {
  const targetLoaders = new Set(target.loaders.map((l) => l.toLowerCase()));
  const loaderOk =
    version.loaders.length === 0 ||
    version.loaders.some((l) => targetLoaders.has(l.toLowerCase()));
  const mcOk =
    version.gameVersions.length === 0 ||
    version.gameVersions.includes(target.mcVersion);
  return loaderOk && mcOk;
}

// A provider's published date can come back empty on a partial response;
// treat an unparseable date as oldest so it never wins a "newest" sort by
// accident.
function publishedTime(version: ProviderVersion): number {
  const t = Date.parse(version.publishedAt);
  return Number.isNaN(t) ? -Infinity : t;
}

function pickNewest(versions: ProviderVersion[]): ProviderVersion | null {
  if (versions.length === 0) return null;
  return [...versions].sort((a, b) => publishedTime(b) - publishedTime(a))[0]!;
}

// Newest release for the target, falling back to the newest version of any
// channel (a project that only ships betas for this MC line still installs).
function pickBestVersion(versions: ProviderVersion[]): ProviderVersion | null {
  if (versions.length === 0) return null;
  const sorted = [...versions].sort((a, b) => publishedTime(b) - publishedTime(a));
  return sorted.find((v) => v.versionType === "release") ?? sorted[0] ?? null;
}

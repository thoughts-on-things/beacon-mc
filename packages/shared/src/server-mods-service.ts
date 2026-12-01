// Server-side mods catalog. The itzg/minecraft-server image consumes a
// `MODRINTH_PROJECTS` env var to fetch plugins on container boot; this
// service is the typed read/write face over that string.
//
// Format invariants we enforce:
//
//   - Each entry is `slug` or `slug:versionId`. Anything else is rejected
//     at parse time so a stray space or comma can't sneak into the env.
//   - Whitespace and empty entries are tolerated on parse (so a manually
//     edited env doesn't blow up) but the *serialized* form is always
//     canonical: comma-joined, no spaces, deduped by slug.
//   - Every UI-driven write must pin a versionId (see `serializeSelection`).
//     The parser still accepts unversioned entries (legacy seed values
//     like `vantage`) but `validateSelection` flags them as "unpinned".
//
// The "selection" is what the admin commits to; the "catalog" is the
// selection enriched with live Modrinth metadata. The web layer renders
// catalogs; staging mutations build selections.
//
// Compatibility validation runs against a target snapshot derived from
// the active loader (server-loader registry) + managed-env so the UI can
// flag "this mod doesn't say it supports 1.21.4 / fabric" before the
// admin commits to a recreate.

import {
  DEFAULT_MOD_PROVIDER,
  MOD_PROVIDER_IDS,
  type ModProvider,
  type ModProviderId,
  type ProviderProjectSummary,
  type ProviderVersion,
} from "./mod-provider.js";
import type { LoaderId, LoaderKind } from "./server-loader.js";

export type ServerModEntry = {
  // Which provider the slug/version ids belong to. Entries parsed from
  // `MODRINTH_PROJECTS` are always "modrinth"; the field exists so a
  // staged selection can mix providers once more are registered (each
  // serializes to its own env bucket — see `serializeServerModsEnv`).
  provider: ModProviderId;
  // Provider slug or project id; the user-visible identifier in the env.
  slug: string;
  // Provider version id when the entry is pinned. Null for legacy
  // unversioned seeds: `validateSelection` surfaces these as warnings.
  versionId: string | null;
};

// Selection identity: entries are keyed by (provider, slug) — the same
// slug from two providers is two different mods.
export function serverModKey(
  entry: Pick<ServerModEntry, "provider" | "slug">,
): string {
  return `${entry.provider}:${entry.slug.toLowerCase()}`;
}

export type ServerModSelection = {
  entries: ServerModEntry[];
};

export type ServerModCatalogEntry = {
  entry: ServerModEntry;
  // Resolved provider project; null when the slug doesn't exist or the
  // provider was unreachable. UI renders as "Unresolved" in that case
  // rather than dropping the row: the env value is still load-bearing.
  project: ProviderProjectSummary | null;
  // Resolved pinned version. Null when `entry.versionId` is null OR the
  // pinned id no longer exists upstream (deleted / yanked).
  version: ProviderVersion | null;
};

export type ServerModCatalog = {
  entries: ServerModCatalogEntry[];
  // Echoed back so the UI doesn't have to re-fetch managed env.
  source: string;
};

export type ServerModTarget = {
  // The version the container is currently configured for (managed env
  // VERSION, falling back to .env MC_VERSION). Used for compat checks.
  mcVersion: string;
  // The active loader, derived from the live container `TYPE` via the
  // server-loader registry. Drives both compat checks and UI copy.
  loaderId: LoaderId;
  loaderLabel: string;
  loaderKind: LoaderKind;
  // Where this loader installs plugins/mods under /data. itzg derives
  // the real path from `TYPE`; this is surfaced for UI terminology
  // ("plugins" vs "mods") only: no code writes to it directly.
  installDir: "plugins" | "mods" | null;
  // Loader facets (the normalized, Modrinth-flavoured vocabulary — see
  // mod-provider.ts) a plugin/mod must intersect to be compatible with
  // this loader: the active loader's `facets`.
  loaders: readonly string[];
};

export type ServerModWarning =
  | { kind: "unpinned"; slug: string }
  | { kind: "unresolved"; slug: string }
  | { kind: "loader-mismatch"; slug: string; mod: string[]; target: string[] }
  | { kind: "version-mismatch"; slug: string; mod: string[]; target: string }
  | { kind: "server-side-unsupported"; slug: string }
  | { kind: "duplicate"; slug: string }
  // A pinned entry's resolved version declares a required Modrinth
  // dependency that isn't itself in the selection. itzg installs each
  // named project but doesn't resolve dependencies, so the missing one
  // would crash-loop the container (e.g. Vantage's Fabric mod needs
  // fabric-api). `dependencyProjectId` is the unmet project's id.
  | { kind: "missing-dependency"; slug: string; dependencyProjectId: string }
  // Two or more mods in the selection require the SAME dependency but pin it
  // to different exact Modrinth version ids (or one pins a version that
  // disagrees with the build already staged). Only one file can win on disk,
  // so the selection has to converge on a single version. `slug` carries the
  // dependency's project id (it may not itself be a named selection entry);
  // `requestedVersionIds` are the distinct exact versions the requirers asked
  // for, and `requiredBy` the slugs that disagree.
  | {
      kind: "dependency-version-conflict";
      slug: string;
      dependencyProjectId: string;
      requestedVersionIds: string[];
      requiredBy: string[];
    };

export type ServerModValidation = {
  ok: boolean;
  warnings: ServerModWarning[];
};

export function isBlockingServerModWarning(warning: ServerModWarning): boolean {
  return warning.kind !== "unpinned";
}

// ---- Parse / serialize ----

// Env key each provider's bucket serializes to. One selection, one env var
// per provider. `MODRINTH_PROJECTS` reaches itzg as-is; `CURSEFORGE_FILES`
// and the custom bucket never do — admin-rpc resolves both to itzg's
// MODS/PLUGINS lists at recreate (direct URLs / cached jar paths). The
// custom key is BEACON_-prefixed so the container-env strip point drops it
// even if that resolution were skipped.
export const CUSTOM_MODS_ENV_KEY = "BEACON_CUSTOM_MODS";
export const SERVER_MODS_ENV_KEYS: Record<ModProviderId, string> = {
  modrinth: "MODRINTH_PROJECTS",
  curseforge: "CURSEFORGE_FILES",
  custom: CUSTOM_MODS_ENV_KEY,
};

// A token is `[provider:]slug[:versionId]`. The provider prefix landed
// with multi-provider support; a bare token is Modrinth, which keeps
// every pre-existing loadout row byte-identical through a parse/serialize
// round-trip.
const ENTRY_REGEX = /^[A-Za-z0-9_\-.]+(?::[A-Za-z0-9_\-.]+){0,2}$/;

const PROVIDER_PREFIXES = new Set<string>(MOD_PROVIDER_IDS);

function parseSelectionTokens(
  value: string | null | undefined,
  defaultProvider: ModProviderId,
): ServerModSelection {
  if (!value) return { entries: [] };
  const seen = new Set<string>();
  const entries: ServerModEntry[] = [];
  for (const raw of value.split(",")) {
    const token = raw.trim();
    if (!token) continue;
    if (!ENTRY_REGEX.test(token)) {
      // Skip malformed tokens: caller can detect by comparing entry
      // count to comma-split count if they need to surface this.
      continue;
    }
    const parts = token.split(":");
    // A leading segment naming a registered provider is a prefix — even
    // in the two-segment form (`curseforge:sodium` is a CurseForge entry,
    // not a Modrinth project called "curseforge" pinned at "sodium").
    let provider = defaultProvider;
    if (parts.length > 1 && PROVIDER_PREFIXES.has(parts[0]!.toLowerCase())) {
      provider = parts.shift()!.toLowerCase() as ModProviderId;
    }
    if (parts.length === 0 || parts.length > 2) continue;
    const slug = parts[0]!;
    const versionId = parts[1] ?? null;
    const key = `${provider}:${slug.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ provider, slug, versionId });
  }
  return { entries };
}

// The canonical parser for a loadout's `modsEnv` selection string.
export function parseServerModsSelection(
  value: string | null | undefined,
): ServerModSelection {
  return parseSelectionTokens(value, "modrinth");
}

// Back-compat alias: `MODRINTH_PROJECTS` values are valid selection
// strings whose bare tokens are Modrinth, so the same parse applies.
export const parseModrinthProjectsEnv = parseServerModsSelection;

// The canonical `modsEnv` selection string: Modrinth entries stay
// unprefixed (byte-stable with every pre-multi-provider row); other
// providers carry their prefix.
export function serializeServerModsSelection(
  selection: ServerModSelection,
): string {
  return selection.entries
    .map((e) => {
      const base = e.versionId ? `${e.slug}:${e.versionId}` : e.slug;
      return e.provider === DEFAULT_MOD_PROVIDER
        ? base
        : `${e.provider}:${base}`;
    })
    .join(",");
}

// Serializes the selection's *Modrinth* bucket — the `MODRINTH_PROJECTS`
// env value. Non-Modrinth entries are skipped by design; they belong to
// their own provider's env key (see `serializeServerModsEnv`).
export function serializeModrinthProjectsEnv(selection: ServerModSelection): string {
  return bucketEnvValue(selection, "modrinth");
}

function bucketEnvValue(
  selection: ServerModSelection,
  provider: ModProviderId,
): string {
  return selection.entries
    .filter((e) => e.provider === provider)
    .map((e) => (e.versionId ? `${e.slug}:${e.versionId}` : e.slug))
    .join(",");
}

// The full env-var view of a selection: one entry per registered
// provider, ALWAYS including empty buckets so a provider whose last mod
// was removed clears its env var instead of leaving a stale value.
// (`CURSEFORGE_FILES` accepts the same `slug[:fileId]` token shape.)
export function serializeServerModsEnv(
  selection: ServerModSelection,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const provider of MOD_PROVIDER_IDS) {
    env[SERVER_MODS_ENV_KEYS[provider]] = bucketEnvValue(selection, provider);
  }
  return env;
}

// Reassembles a selection from a container/managed env map — the inverse
// of `serializeServerModsEnv`. Each provider's env var parses with that
// provider as the bare-token default (a `CURSEFORGE_FILES` value has no
// prefixes).
export function selectionFromEnv(
  env: Record<string, string | undefined>,
): ServerModSelection {
  const entries: ServerModEntry[] = [];
  const seen = new Set<string>();
  for (const provider of MOD_PROVIDER_IDS) {
    const parsed = parseSelectionTokens(
      env[SERVER_MODS_ENV_KEYS[provider]],
      provider,
    );
    for (const entry of parsed.entries) {
      const key = serverModKey(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
    }
  }
  return { entries };
}

// ---- Catalog (selection + provider metadata) ----

// A caller-supplied provider-client lookup. Allowed to THROW for an
// unconfigured provider (CurseForge without an API key): that provider's
// entries then resolve to `project: null` — surfaced by validation as
// "unresolved" — instead of blanking the whole catalog.
export type ModProviderLookup = (id: ModProviderId) => ModProvider;

export async function loadServerModCatalog(
  getClient: ModProviderLookup,
  envValue: string | null | undefined,
): Promise<ServerModCatalog> {
  const selection = parseServerModsSelection(envValue);

  // Group by provider so each catalog resolves against its own client
  // (ids are only meaningful within one provider's namespace).
  const byProvider = new Map<ModProviderId, ServerModEntry[]>();
  for (const entry of selection.entries) {
    const list = byProvider.get(entry.provider) ?? [];
    list.push(entry);
    byProvider.set(entry.provider, list);
  }

  const resolved = new Map<string, ServerModCatalogEntry>();
  await Promise.all(
    [...byProvider.entries()].map(async ([provider, entries]) => {
      let client: ModProvider | null = null;
      try {
        client = getClient(provider);
      } catch {
        client = null;
      }
      const projects = client
        ? await client.resolveProjects(entries.map((e) => e.slug))
        : new Map<string, ProviderProjectSummary | null>();
      await Promise.all(
        entries.map(async (entry) => {
          const project = projects.get(entry.slug) ?? null;
          let version: ProviderVersion | null = null;
          if (entry.versionId && project && client) {
            try {
              version = await client.getVersion(entry.versionId);
            } catch {
              version = null;
            }
          }
          resolved.set(serverModKey(entry), { entry, project, version });
        }),
      );
    }),
  );

  return {
    // Preserve selection order regardless of per-provider fan-out timing.
    entries: selection.entries.map((entry) => resolved.get(serverModKey(entry))!),
    source: envValue ?? "",
  };
}

// ---- Validation ----

// Extra knowledge a caller can feed the otherwise-pure validator. Modrinth
// dependency edges are side-agnostic ("required" doesn't say required *where*),
// so a server mod can declare a required dependency on a client-only library
// (`server_side: unsupported`). That dependency isn't a real server
// requirement: itzg would never run it, and the operator can't satisfy it on
// the server. `serverUnsupportedDependencyIds` lists those project ids so the
// missing-dependency / version-conflict checks skip them. The caller resolves
// the sides (a Modrinth round-trip); the validator stays pure.
export type ValidateSelectionOptions = {
  serverUnsupportedDependencyIds?: ReadonlySet<string>;
};

// `resolved` is keyed by `serverModKey(entry)` — (provider, slug) — so
// two providers' same-named projects can't shadow each other.
export function validateSelection(
  selection: ServerModSelection,
  resolved: Map<string, { project: ProviderProjectSummary | null; version: ProviderVersion | null }>,
  target: ServerModTarget,
  options: ValidateSelectionOptions = {},
): ServerModValidation {
  const warnings: ServerModWarning[] = [];
  const seen = new Set<string>();
  const targetLoaders = new Set(target.loaders.map((l) => l.toLowerCase()));
  const serverUnsupportedDeps =
    options.serverUnsupportedDependencyIds ?? new Set<string>();

  // Project ids present in the selection: a required dependency that
  // resolves to one of these is satisfied. Unresolved entries contribute
  // nothing, so a dependency on an unresolved slug still flags as missing.
  const selectedProjectIds = new Set<string>();
  for (const resolution of resolved.values()) {
    if (resolution.project) selectedProjectIds.add(resolution.project.projectId);
  }

  for (const entry of selection.entries) {
    const key = serverModKey(entry);
    if (seen.has(key)) {
      warnings.push({ kind: "duplicate", slug: entry.slug });
      continue;
    }
    seen.add(key);

    const resolution = resolved.get(key);
    if (!resolution || !resolution.project) {
      warnings.push({ kind: "unresolved", slug: entry.slug });
      continue;
    }

    if (!entry.versionId) {
      warnings.push({ kind: "unpinned", slug: entry.slug });
    }

    if (resolution.project.serverSide === "unsupported") {
      warnings.push({ kind: "server-side-unsupported", slug: entry.slug });
    }

    const sourceLoaders = resolution.version?.loaders ?? resolution.project.loaders;
    const modLoadersLower = new Set(sourceLoaders.map((l) => l.toLowerCase()));
    const intersects = [...modLoadersLower].some((l) => targetLoaders.has(l));
    if (!intersects && sourceLoaders.length > 0) {
      warnings.push({
        kind: "loader-mismatch",
        slug: entry.slug,
        mod: sourceLoaders,
        target: [...target.loaders],
      });
    }

    const sourceVersions =
      resolution.version?.gameVersions ?? resolution.project.gameVersions;
    if (sourceVersions.length > 0 && !sourceVersions.includes(target.mcVersion)) {
      warnings.push({
        kind: "version-mismatch",
        slug: entry.slug,
        mod: sourceVersions,
        target: target.mcVersion,
      });
    }

    // Required dependencies are only knowable from a resolved (pinned)
    // version: Modrinth lists them per-version. Unpinned entries already
    // carry a warning, so skipping them here doesn't hide a clean apply.
    for (const dep of resolution.version?.dependencies ?? []) {
      if (dep.dependencyType !== "required" || !dep.projectId) continue;
      if (selectedProjectIds.has(dep.projectId)) continue;
      // A client-only dependency (server_side: unsupported) isn't a server
      // requirement — the parent's Modrinth edge is side-agnostic, but on the
      // server there's nothing to satisfy. Don't flag it missing.
      if (serverUnsupportedDeps.has(dep.projectId)) continue;
      warnings.push({
        kind: "missing-dependency",
        slug: entry.slug,
        dependencyProjectId: dep.projectId,
      });
    }
  }

  for (const conflict of detectDependencyConflicts(
    selection,
    resolved,
    serverUnsupportedDeps,
  )) {
    warnings.push(conflict);
  }

  return {
    ok: warnings.every((w) => w.kind === "unpinned"),
    warnings,
  };
}

// Cross-mod version reconciliation check. Walks every resolved entry's
// required dependencies and groups them by the dependency's project id. A
// group is in conflict when two requirers pin *different* exact version ids,
// or when a requirer pins an exact version that disagrees with the build the
// dependency is already staged at. Only one jar per project lands in the mods
// dir, so a conflict means the selection can't be satisfied as written — the
// operator (or the resolver's reconciliation) has to converge on one version.
function detectDependencyConflicts(
  selection: ServerModSelection,
  resolved: Map<
    string,
    { project: ProviderProjectSummary | null; version: ProviderVersion | null }
  >,
  serverUnsupportedDeps: ReadonlySet<string> = new Set<string>(),
): Extract<ServerModWarning, { kind: "dependency-version-conflict" }>[] {
  // projectId → the exact version the selection itself stages it at (the
  // pinned env entry whose project resolves to this id), or null when the
  // dependency isn't an explicit selection entry.
  const stagedVersionByProjectId = new Map<string, string | null>();
  for (const entry of selection.entries) {
    const resolution = resolved.get(serverModKey(entry));
    const projectId = resolution?.project?.projectId;
    if (projectId && !stagedVersionByProjectId.has(projectId)) {
      stagedVersionByProjectId.set(projectId, entry.versionId);
    }
  }

  // projectId → who requires it and the exact version (if any) they ask for.
  const requirersByProjectId = new Map<
    string,
    { slug: string; versionId: string | null }[]
  >();
  for (const entry of selection.entries) {
    const resolution = resolved.get(serverModKey(entry));
    for (const dep of resolution?.version?.dependencies ?? []) {
      if (dep.dependencyType !== "required" || !dep.projectId) continue;
      const list = requirersByProjectId.get(dep.projectId) ?? [];
      if (!list.some((r) => r.slug.toLowerCase() === entry.slug.toLowerCase())) {
        list.push({ slug: entry.slug, versionId: dep.versionId });
      }
      requirersByProjectId.set(dep.projectId, list);
    }
  }

  const conflicts: Extract<
    ServerModWarning,
    { kind: "dependency-version-conflict" }
  >[] = [];
  for (const [projectId, requirers] of requirersByProjectId) {
    // A client-only dependency carries no server-side version constraint to
    // reconcile — skip it so a side-agnostic edge can't manufacture a conflict.
    if (serverUnsupportedDeps.has(projectId)) continue;
    const stagedVersion = stagedVersionByProjectId.get(projectId) ?? null;
    const rec = reconcileDependencyVersion(requirers, stagedVersion);
    if (rec.conflict) {
      conflicts.push({
        kind: "dependency-version-conflict",
        slug: projectId,
        dependencyProjectId: projectId,
        requestedVersionIds: rec.requestedVersionIds,
        // Only the mods that actually pinned a version are culprits — a mod
        // that floats can't be the reason two versions are in conflict.
        requiredBy: rec.pinningSlugs,
      });
    }
  }
  return conflicts;
}

// The required-dependency project ids a selection declares that aren't already
// satisfied by a selected project. These are exactly the ids a side-aware
// caller resolves to decide whether a "missing" dependency is a real server
// requirement or a client-only library the server doesn't need (see
// `ValidateSelectionOptions`). Pure: it reads only the already-resolved
// selection versions, so the Modrinth round-trip stays the caller's choice.
export function unsatisfiedRequiredDependencyIds(
  selection: ServerModSelection,
  resolved: Map<
    string,
    { project: ProviderProjectSummary | null; version: ProviderVersion | null }
  >,
): string[] {
  const satisfied = new Set<string>();
  for (const resolution of resolved.values()) {
    if (resolution.project) satisfied.add(resolution.project.projectId);
  }
  const ids = new Set<string>();
  for (const entry of selection.entries) {
    const resolution = resolved.get(serverModKey(entry));
    for (const dep of resolution?.version?.dependencies ?? []) {
      if (dep.dependencyType !== "required" || !dep.projectId) continue;
      if (satisfied.has(dep.projectId)) continue;
      ids.add(dep.projectId);
    }
  }
  return [...ids];
}

// ---- Required-dependency closure ----

// One mod that requires a dependency, and the exact version (if any) it pins
// for it. Modrinth lets a dependency ref name a specific build; `versionId`
// null means "any compatible version is fine."
export type DependencyRequirer = {
  slug: string;
  versionId: string | null;
};

// A required Modrinth dependency declared by one or more pinned versions,
// reduced to the project id plus every requirer and the version each pins.
// Pure: turning the id into a project + a reconciled version (a Modrinth
// round-trip) happens in admin-rpc's resolver, which walks this closure round
// by round and reconciles the requirers' pins into a single version.
export type RequiredDependencyRef = {
  projectId: string;
  // Every selection slug whose pinned version needs this project, each with
  // the exact version it requested (null = floats). The resolver reconciles
  // these into one version and flags a conflict when the exact pins disagree.
  requiredBy: DependencyRequirer[];
};

// Collect the required dependencies declared by `versions` that aren't
// already satisfied. `satisfiedProjectIds` is the set the caller considers
// present (the selection's resolved project ids, plus whatever an iterative
// walk has already queued), so a closure pass never re-proposes a dependency
// it has seen. Only `required` deps with a project id matter: optional /
// embedded / incompatible refs can't crash-loop a boot when absent, and a
// ref without a project id isn't actionable. Unlike a "first pin wins" merge,
// this keeps EVERY requirer's pin so the resolver can reconcile them and
// detect when two mods demand different exact builds of the same dependency.
export function collectRequiredDependencies(
  versions: Iterable<{ slug: string; version: ProviderVersion | null }>,
  satisfiedProjectIds: ReadonlySet<string>,
): RequiredDependencyRef[] {
  const byProject = new Map<string, RequiredDependencyRef>();
  for (const { slug, version } of versions) {
    if (!version) continue;
    for (const dep of version.dependencies) {
      if (dep.dependencyType !== "required" || !dep.projectId) continue;
      if (satisfiedProjectIds.has(dep.projectId)) continue;
      const existing = byProject.get(dep.projectId);
      if (existing) {
        if (!existing.requiredBy.some((r) => r.slug === slug)) {
          existing.requiredBy.push({ slug, versionId: dep.versionId });
        }
      } else {
        byProject.set(dep.projectId, {
          projectId: dep.projectId,
          requiredBy: [{ slug, versionId: dep.versionId }],
        });
      }
    }
  }
  return [...byProject.values()];
}

// Reduce a dependency's requirers to the distinct exact versions they pinned.
// Length ≥ 2 ⇒ the requirers disagree and the resolver must pick one. An empty
// result means every requirer floats, so the resolver is free to pick the best
// compatible version for the target.
export function requestedVersionIds(
  requirers: readonly DependencyRequirer[],
): string[] {
  return [
    ...new Set(
      requirers.map((r) => r.versionId).filter((v): v is string => v !== null),
    ),
  ];
}

export type DependencyVersionReconciliation = {
  // The requirers disagree: two pin different exact versions, or one pins an
  // exact version that isn't the build the dependency is staged at.
  conflict: boolean;
  // The distinct exact versions in play — the requirers' pins, plus the staged
  // build when it differs. Drives the conflict UI and warning.
  requestedVersionIds: string[];
  // The requirers that actually pinned an exact version: the ones with a
  // demand that can conflict. A floating requirer never disagrees, so it's
  // never named as a culprit.
  pinningSlugs: string[];
};

// The single source of truth for "do these requirers agree on a version?",
// shared by `validateSelection` (the pure apply/save gate) and admin-rpc's
// resolver (the live reconciliation graph) so the blocking warning and the UI
// conflict card never diverge. `stagedVersionId` is the version the dependency
// is currently pinned at in the selection, or null when it isn't staged yet.
export function reconcileDependencyVersion(
  requirers: readonly DependencyRequirer[],
  stagedVersionId: string | null,
): DependencyVersionReconciliation {
  const exact = requestedVersionIds(requirers);
  const disagreesWithStaged =
    stagedVersionId !== null && exact.some((v) => v !== stagedVersionId);
  return {
    conflict: exact.length >= 2 || disagreesWithStaged,
    requestedVersionIds:
      stagedVersionId !== null
        ? [...new Set([stagedVersionId, ...exact])]
        : exact,
    pinningSlugs: requirers
      .filter((r) => r.versionId !== null)
      .map((r) => r.slug),
  };
}

// ---- Update detection ----

// An available upgrade for a pinned selection entry: the newest compatible
// build that supersedes what's installed. Computed by admin-rpc (which holds
// the Modrinth client) from `selectUpgradeVersion`; surfaced by the web layer
// as the "Updates available" panel.
export type ServerModUpdate = {
  provider: ModProviderId;
  slug: string;
  projectId: string;
  title: string;
  iconUrl: string | null;
  // The build currently pinned in the selection.
  fromVersionId: string;
  fromVersionNumber: string | null;
  fromPublishedAt: string | null;
  // The newer build we'd move to.
  toVersionId: string;
  toVersionNumber: string;
  toVersionType: ProviderVersion["versionType"];
  toPublishedAt: string;
  changelog: string | null;
};

const STABILITY_RANK: Record<ProviderVersion["versionType"], number> = {
  release: 3,
  beta: 2,
  alpha: 1,
};

// Pick the newest candidate that genuinely supersedes the pinned build, or
// null when the pin is already current (or we can't tell). Modrinth version
// *numbers* are too inconsistent to compare lexically, so recency is decided
// by publish date — the same signal the resolver already trusts. Guards:
//
//   - A null pin can't be "upgraded" (the unpinned warning covers that case).
//   - We never propose a *less* stable channel than the pin: a release stays on
//     releases; a beta may move to a newer beta or release.
//   - A candidate must be a different build published strictly after the pin,
//     so a re-list of the same date never reads as an update.
export function selectUpgradeVersion(
  pinned: ProviderVersion | null,
  candidates: readonly ProviderVersion[],
): ProviderVersion | null {
  if (!pinned) return null;
  const pinnedAt = Date.parse(pinned.publishedAt);
  if (Number.isNaN(pinnedAt)) return null;
  const minRank = STABILITY_RANK[pinned.versionType];

  let best: ProviderVersion | null = null;
  let bestAt = pinnedAt;
  for (const candidate of candidates) {
    if (candidate.versionId === pinned.versionId) continue;
    if (STABILITY_RANK[candidate.versionType] < minRank) continue;
    const at = Date.parse(candidate.publishedAt);
    if (Number.isNaN(at) || at <= bestAt) continue;
    best = candidate;
    bestAt = at;
  }
  return best;
}

// ---- Selection mutation helpers ----

export function addToSelection(
  selection: ServerModSelection,
  entry: ServerModEntry,
): ServerModSelection {
  const filtered = selection.entries.filter(
    (e) => serverModKey(e) !== serverModKey(entry),
  );
  return { entries: [...filtered, entry] };
}

export function removeFromSelection(
  selection: ServerModSelection,
  slug: string,
  provider: ModProviderId = DEFAULT_MOD_PROVIDER,
): ServerModSelection {
  const key = serverModKey({ provider, slug });
  return {
    entries: selection.entries.filter((e) => serverModKey(e) !== key),
  };
}

export function diffSelections(
  previous: ServerModSelection,
  next: ServerModSelection,
): {
  added: ServerModEntry[];
  removed: ServerModEntry[];
  changed: { previous: ServerModEntry; next: ServerModEntry }[];
} {
  const previousMap = new Map(previous.entries.map((e) => [serverModKey(e), e]));
  const nextMap = new Map(next.entries.map((e) => [serverModKey(e), e]));
  const added: ServerModEntry[] = [];
  const removed: ServerModEntry[] = [];
  const changed: { previous: ServerModEntry; next: ServerModEntry }[] = [];

  for (const [key, n] of nextMap) {
    const p = previousMap.get(key);
    if (!p) {
      added.push(n);
      continue;
    }
    if (p.versionId !== n.versionId) {
      changed.push({ previous: p, next: n });
    }
  }
  for (const [key, p] of previousMap) {
    if (!nextMap.has(key)) removed.push(p);
  }
  return { added, removed, changed };
}

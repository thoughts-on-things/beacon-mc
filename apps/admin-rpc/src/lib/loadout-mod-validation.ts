import {
  loadoutActivationPatch,
  type Loadout,
} from "@beacon/shared/loadouts-service";
import { resolveEffectiveType } from "@beacon/shared/managed-env-service";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";
import type { ModProvider, ModProviderId } from "@beacon/shared/mod-provider";
import { resolveActiveLoader } from "@beacon/shared/server-loader";
import {
  loadServerModCatalog,
  parseServerModsSelection,
  serverModKey,
  validateSelection,
  type ModProviderLookup,
  type ServerModCatalogEntry,
  type ServerModSelection,
  type ServerModTarget,
  type ServerModValidation,
  type ServerModWarning,
} from "@beacon/shared/server-mods-service";

function requireExplicitMcVersion(raw: string | undefined): string {
  const version = raw?.trim();
  if (!version || parseMinecraftReleaseVersion(version) === null) {
    throw new Error("MC_VERSION must be set to an explicit Minecraft release.");
  }
  return version;
}

function resolveEffectiveEnvValue(
  key: string,
  patch: Record<string, string>,
  currentManaged: Record<string, string>,
  liveEnv: Record<string, string>,
  fallback?: string,
): string | undefined {
  if (Object.prototype.hasOwnProperty.call(patch, key)) {
    return patch[key] || liveEnv[key] || fallback;
  }
  return currentManaged[key] || liveEnv[key] || fallback;
}

export type LoadoutModContext = {
  currentManaged?: Record<string, string>;
  liveEnv?: Record<string, string>;
  fallbackMcVersion?: string;
};

// The (MC version, loader) a loadout's mods are checked against. A loadout is
// total (it pins TYPE + VERSION), so this resolves off the loadout itself;
// the live env only fills gaps for legacy rows mid-migration.
export function resolveLoadoutModTarget(
  loadout: Pick<Loadout, "env" | "worldName" | "modsEnv">,
  context: LoadoutModContext = {},
): ServerModTarget {
  const currentManaged = context.currentManaged ?? {};
  const liveEnv = context.liveEnv ?? {};
  const patch = loadoutActivationPatch(loadout, currentManaged);
  const mcVersion = requireExplicitMcVersion(
    resolveEffectiveEnvValue(
      "VERSION",
      patch,
      currentManaged,
      liveEnv,
      context.fallbackMcVersion,
    ),
  );
  const effectiveType = resolveEffectiveType(patch, currentManaged, liveEnv);
  const loader = resolveActiveLoader(effectiveType ? { TYPE: effectiveType } : {});
  return {
    mcVersion,
    loaderId: loader.id,
    loaderLabel: loader.label,
    loaderKind: loader.kind,
    installDir: loader.installDir,
    loaders: loader.facets,
  };
}

export async function validateLoadoutModSelection(
  getClient: ModProviderLookup,
  loadout: Pick<Loadout, "env" | "worldName" | "modsEnv">,
  context: LoadoutModContext = {},
): Promise<ServerModValidation> {
  const selection = parseServerModsSelection(loadout.modsEnv);
  if (selection.entries.length === 0) {
    return { ok: true, warnings: [] };
  }

  const target = resolveLoadoutModTarget(loadout, context);
  const catalog = await loadServerModCatalog(getClient, loadout.modsEnv);
  const resolved = resolvedMap(catalog.entries);
  const serverUnsupportedDependencyIds =
    await resolveServerUnsupportedDependencyIds(getClient, selection, resolved);
  return validateSelection(selection, resolved, target, {
    serverUnsupportedDependencyIds,
  });
}

function resolvedMap(entries: readonly ServerModCatalogEntry[]) {
  return new Map(
    entries.map((entry) => [
      serverModKey(entry.entry),
      { project: entry.project, version: entry.version },
    ] as const),
  );
}

// The project ids of required dependencies that don't actually run on the
// server (`server_side: unsupported`), so the validator can ignore the
// side-agnostic dependency edges that point at them. Dependency ids live
// in the *requiring entry's* provider namespace, so the unsatisfied set is
// gathered and resolved per provider; an unconfigured provider contributes
// nothing (its entries are already unresolved). Already-resolved selection
// projects are free — only unsatisfied ids cost a (cached, deduped)
// round-trip, and only when there are any.
export async function resolveServerUnsupportedDependencyIds(
  getClient: ModProviderLookup,
  selection: ServerModSelection,
  resolved: ReturnType<typeof resolvedMap>,
): Promise<Set<string>> {
  const ids = new Set<string>();
  const satisfied = new Set<string>();
  for (const resolution of resolved.values()) {
    if (resolution.project) {
      satisfied.add(resolution.project.projectId);
      if (resolution.project.serverSide === "unsupported") {
        ids.add(resolution.project.projectId);
      }
    }
  }

  const unsatisfiedByProvider = new Map<ModProviderId, Set<string>>();
  for (const entry of selection.entries) {
    const resolution = resolved.get(serverModKey(entry));
    for (const dep of resolution?.version?.dependencies ?? []) {
      if (dep.dependencyType !== "required" || !dep.projectId) continue;
      if (satisfied.has(dep.projectId)) continue;
      const set = unsatisfiedByProvider.get(entry.provider) ?? new Set<string>();
      set.add(dep.projectId);
      unsatisfiedByProvider.set(entry.provider, set);
    }
  }

  for (const [provider, depIds] of unsatisfiedByProvider) {
    let client: ModProvider;
    try {
      client = getClient(provider);
    } catch {
      continue;
    }
    const projects = await client.resolveProjects([...depIds]);
    for (const [id, project] of projects) {
      if (project?.serverSide === "unsupported") ids.add(id);
    }
  }
  return ids;
}

// Save-time, human-readable verification of a loadout's server mods. Resolves
// every compatibility problem to plain language with the mod's NAME (and the
// dependency's name, not its raw project id) so the editor can show what to
// fix without the operator hunting a project id. Returns [] for a clean
// selection — and, deliberately, for any provider failure: an outage must
// never block a save, and the editor's live resolver already surfaces
// reachability errors.
export async function describeLoadoutModWarnings(
  getClient: ModProviderLookup,
  loadout: Pick<Loadout, "env" | "worldName" | "modsEnv">,
  context: LoadoutModContext = {},
): Promise<string[]> {
  const selection = parseServerModsSelection(loadout.modsEnv);
  if (selection.entries.length === 0) return [];

  try {
    const target = resolveLoadoutModTarget(loadout, context);
    const catalog = await loadServerModCatalog(getClient, loadout.modsEnv);
    const resolved = resolvedMap(catalog.entries);
    const serverUnsupportedDependencyIds =
      await resolveServerUnsupportedDependencyIds(getClient, selection, resolved);
    const { warnings } = validateSelection(selection, resolved, target, {
      serverUnsupportedDependencyIds,
    });
    if (warnings.length === 0) return [];

    // slug → display title, for friendly subjects; slug → provider, so a
    // warning's dependency id resolves through the requirer's provider.
    const titleBySlug = new Map<string, string>();
    const providerBySlug = new Map<string, ModProviderId>();
    for (const entry of catalog.entries) {
      const key = entry.entry.slug.toLowerCase();
      titleBySlug.set(key, entry.project?.title ?? entry.entry.slug);
      if (!providerBySlug.has(key)) {
        providerBySlug.set(key, entry.entry.provider);
      }
    }
    const titleFor = (slug: string) =>
      titleBySlug.get(slug.toLowerCase()) ?? slug;

    // Resolve dependency project ids (missing + conflicting) to names, one
    // batch per provider, so the copy names the mod, not a raw project id.
    const depIdsByProvider = new Map<ModProviderId, Set<string>>();
    for (const w of warnings) {
      if (
        w.kind !== "missing-dependency" &&
        w.kind !== "dependency-version-conflict"
      ) {
        continue;
      }
      const provider =
        providerBySlug.get(w.slug.toLowerCase()) ?? ("modrinth" as const);
      const set = depIdsByProvider.get(provider) ?? new Set<string>();
      set.add(w.dependencyProjectId);
      depIdsByProvider.set(provider, set);
    }
    const depNames = new Map<string, string>();
    for (const [provider, depIds] of depIdsByProvider) {
      let client: ModProvider;
      try {
        client = getClient(provider);
      } catch {
        continue;
      }
      const projects = await client.resolveProjects([...depIds]);
      for (const [id, project] of projects) {
        depNames.set(id, project?.title ?? id);
      }
    }

    return warnings.map((w) =>
      describeWarning(w, titleFor, depNames, target.loaderLabel),
    );
  } catch {
    return [];
  }
}

function describeWarning(
  warning: ServerModWarning,
  titleFor: (slug: string) => string,
  depNames: Map<string, string>,
  loaderLabel: string,
): string {
  switch (warning.kind) {
    case "missing-dependency": {
      const dep = depNames.get(warning.dependencyProjectId) ?? "a required mod";
      return `${titleFor(warning.slug)} needs ${dep}, which isn't in this loadout. Add it in the Mods section so the server can boot.`;
    }
    case "dependency-version-conflict": {
      const dep = depNames.get(warning.dependencyProjectId) ?? "a shared dependency";
      const requirers = warning.requiredBy.map((slug) => titleFor(slug));
      const who =
        requirers.length > 1
          ? `${requirers.slice(0, -1).join(", ")} and ${requirers.at(-1)}`
          : requirers[0] ?? "two mods";
      return `${who} require different versions of ${dep}. Only one can install — pick a single version in the Mods section.`;
    }
    case "loader-mismatch":
      return `${titleFor(warning.slug)} targets ${warning.mod.join(", ")}, not ${loaderLabel} — it won't load. Pick a ${loaderLabel} build or remove it.`;
    case "version-mismatch":
      return `${titleFor(warning.slug)} doesn't list Minecraft ${warning.target} — it may fail to load. Pick a compatible version.`;
    case "server-side-unsupported":
      return `${titleFor(warning.slug)} is a client-only mod and won't run on the server.`;
    case "duplicate":
      return `${titleFor(warning.slug)} is listed more than once.`;
    case "unresolved":
      return `${warning.slug} couldn't be found on its mod provider — check the slug or remove it.`;
    case "unpinned":
      return `${titleFor(warning.slug)} isn't pinned to a version and can change on the next restart. Pin it in the Mods section.`;
  }
}

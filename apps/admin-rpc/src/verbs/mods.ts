// Admin-facing read verbs for the /mods page. None of these mutate
// server state: staging + apply are tracked separately and gate on
// backups. These verbs are intentionally safe to call from any catalog
// refresh / search keystroke; the underlying Modrinth client owns the
// cache + rate-limit guards.

import { inArray } from "drizzle-orm";
import { defineVerb } from "./registry.js";
import {
  DEFAULT_MOD_PROVIDER,
  getModProviderInfo,
} from "@beacon/shared/mod-provider";
import { user } from "@beacon/shared/db";
import { listOperations } from "@beacon/shared/operations-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { getLoadout } from "@beacon/shared/loadouts-service";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";
import {
  loadServerModCatalog,
  isBlockingServerModWarning,
  parseServerModsSelection,
  selectionFromEnv,
  serializeServerModsSelection,
  serverModKey,
  SERVER_MODS_ENV_KEYS,
  validateSelection,
  type ServerModTarget,
  type ServerModUpdate,
} from "@beacon/shared/server-mods-service";
import {
  getLoaderById,
  resolveEffectiveLoader,
} from "@beacon/shared/server-loader";
import {
  getModProvider,
  getModProviderLookup,
  modProviderAvailability,
  unavailableProviders,
} from "../lib/mod-providers.js";
import { getLiveContainerEnv } from "../lib/live-container-env.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";
import { toWireProject, toWireVersion } from "../lib/provider-wire.js";
import { resolveServerModSelection } from "../lib/server-mod-resolver.js";
import { computeServerModUpdates } from "../lib/server-mod-updates.js";
import {
  resolveLoadoutModTarget,
  resolveServerUnsupportedDependencyIds,
} from "../lib/loadout-mod-validation.js";

// Resolves the (mcVersion, loader, mods env) inputs every mods.* verb
// needs. Precedence: managed override → live container env → .env
// fallback. The loader is derived from the resolved `TYPE`.
async function resolveModsContext(ctx: {
  db: Parameters<typeof getManagedEnv>[0];
}): Promise<{ envValue: string; target: ServerModTarget }> {
  const overrides = getManagedEnv(ctx.db);
  const containerEnv = await getLiveContainerEnv();
  // Combine every provider's env bucket into one selection string.
  // Precedence per bucket: managed override → live container → .env seed.
  const envValue = serializeServerModsSelection(
    selectionFromEnv({
      [SERVER_MODS_ENV_KEYS.modrinth]:
        overrides.MODRINTH_PROJECTS ||
        containerEnv.MODRINTH_PROJECTS ||
        process.env.MC_MODRINTH_PROJECTS ||
        "",
      [SERVER_MODS_ENV_KEYS.curseforge]:
        overrides.CURSEFORGE_FILES || containerEnv.CURSEFORGE_FILES || "",
      // BEACON_-prefixed, so it only ever lives in managed env.
      [SERVER_MODS_ENV_KEYS.custom]: overrides[SERVER_MODS_ENV_KEYS.custom] || "",
    }),
  );
  const mcVersion =
    overrides.VERSION || containerEnv.VERSION || process.env.MC_VERSION?.trim();
  if (!mcVersion || parseMinecraftReleaseVersion(mcVersion) === null) {
    throw new Error("MC_VERSION must be set to an explicit Minecraft release.");
  }
  const loader = resolveEffectiveLoader(overrides, containerEnv);
  return {
    envValue,
    target: {
      mcVersion,
      loaderId: loader.id,
      loaderLabel: loader.label,
      loaderKind: loader.kind,
      installDir: loader.installDir,
      loaders: loader.facets,
    },
  };
}

// Same shape as `resolveModsContext`, but anchored to a specific loadout's
// SAVED mod set and its declared loader/MC (the loadout's TYPE/VERSION over the
// live container). Lets the central mods hub render and check any loadout's
// mods, not just whatever the container happens to be running.
async function resolveModsContextForLoadout(
  ctx: { db: Parameters<typeof getManagedEnv>[0] },
  loadoutId: string,
): Promise<{ envValue: string; target: ServerModTarget }> {
  const loadout = getLoadout(ctx.db, loadoutId);
  if (!loadout) throw new Error(`loadout not found: ${loadoutId}`);
  const overrides = getManagedEnv(ctx.db);
  const containerEnv = await getLiveContainerEnv();
  const target = resolveLoadoutModTarget(loadout, {
    currentManaged: overrides,
    liveEnv: containerEnv,
    fallbackMcVersion: process.env.MC_VERSION?.trim(),
  });
  return { envValue: loadout.modsEnv, target };
}

export const providers = defineVerb("mods.providers", async () => {
  return { providers: await modProviderAvailability() };
});

export const getCatalog = defineVerb("mods.getCatalog", async (args, ctx) => {
  const lookup = getModProviderLookup();
  const { envValue, target } = args.loadoutId
    ? await resolveModsContextForLoadout(ctx, args.loadoutId)
    : await resolveModsContext(ctx);

  // Load the catalog; if a provider is unreachable we still want to
  // surface the parsed entries so the UI never goes blank on outage.
  let catalog;
  try {
    catalog = await loadServerModCatalog(lookup, envValue);
  } catch {
    const selection = parseServerModsSelection(envValue);
    catalog = {
      entries: selection.entries.map((entry) => ({
        entry,
        project: null,
        version: null,
      })),
      source: envValue,
    };
  }

  const resolved = new Map(
    catalog.entries.map((e) => [
      serverModKey(e.entry),
      { project: e.project, version: e.version },
    ] as const),
  );
  const selection = parseServerModsSelection(envValue);
  // A client-only library a server mod "requires" (server_side: unsupported)
  // isn't a real server dependency — don't surface it as missing. Best-effort:
  // a provider hiccup leaves the set empty and the catalog still renders.
  let serverUnsupportedDependencyIds = new Set<string>();
  try {
    serverUnsupportedDependencyIds = await resolveServerUnsupportedDependencyIds(
      lookup,
      selection,
      resolved,
    );
  } catch {
    serverUnsupportedDependencyIds = new Set<string>();
  }
  const validation = validateSelection(selection, resolved, target, {
    serverUnsupportedDependencyIds,
  });

  // Best-effort: a provider hiccup must surface the catalog, just without the
  // "updates available" affordance, rather than blanking the whole page.
  let updates: ServerModUpdate[] = [];
  try {
    updates = await computeServerModUpdates(lookup, catalog.entries, target);
  } catch {
    updates = [];
  }

  return {
    entries: catalog.entries.map((row) => ({
      entry: row.entry,
      project: row.project ? toWireProject(row.project) : null,
      version: row.version ? toWireVersion(row.version) : null,
    })),
    source: catalog.source,
    target: {
      mcVersion: target.mcVersion,
      loaderId: target.loaderId,
      loaderLabel: target.loaderLabel,
      loaderKind: target.loaderKind,
      installDir: target.installDir,
      loaders: [...target.loaders],
    },
    validation,
    updates,
  };
});

export const search = defineVerb(
  "mods.search",
  async (args, ctx) => {
    const provider = args.provider ?? DEFAULT_MOD_PROVIDER;
    if (!args.query.trim() && !getModProviderInfo(provider).listsWithoutQuery) {
      return { hits: [], total: 0 };
    }
    const client = getModProvider(provider);
    const { target } = await resolveModsContext(ctx);
    // Vanilla has no plugin/mod surface: its `facets` are empty,
    // which would make the provider's loader filter a no-op and return
    // noise. Short-circuit so the UI never offers an install on Vanilla.
    if (target.loaderKind === "vanilla") {
      return { hits: [], total: 0 };
    }
    // `?? target` only when the caller didn't pass anything: an
    // explicitly-empty array means "no filter", so an operator can
    // search the provider wholesale (e.g. browsing a different loader's
    // ecosystem) without the editor's loader/MC default fighting them.
    const result = await client.searchProjects({
      query: args.query,
      limit: args.limit ?? 20,
      loaders: args.loaders !== undefined ? args.loaders : target.loaders,
      gameVersions:
        args.gameVersions !== undefined
          ? args.gameVersions
          : [target.mcVersion],
      sort: args.sort,
      categories: args.categories,
      // Hide client-only mods by default (a Paper server can't load them), but
      // the "Show all" override lifts it so an operator can stage anything.
      serverSide: args.includeAllSides
        ? undefined
        : ["required", "optional", "unknown"],
      // Modrinth's taxonomy treats Paper-runnable projects as a mix of
      // `plugin` (most) and `mod` (some legacy or cross-loader projects
      // like WorldEdit). The loader + server_side filters do the actual
      // narrowing; constraining to "plugin" alone hides legitimate hits.
      projectTypes: ["plugin", "mod"],
    });
    return {
      hits: result.hits.map(toWireProject),
      total: result.total,
    };
  },
);

function targetForLoader(
  loaderId: string,
  mcVersion: string,
): ServerModTarget {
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

// The target a resolve runs against. When the loadout editor fully specifies
// loader + MC (its declared loadout, possibly different from what's running)
// we honour it WITHOUT reading the live container — so resolving works even
// before a server exists. Otherwise gaps fill from the live target.
async function resolveTarget(
  ctx: { db: Parameters<typeof getManagedEnv>[0] },
  loaderId: string | undefined,
  mcVersion: string | undefined,
): Promise<ServerModTarget> {
  const loader = loaderId ? getLoaderById(loaderId) : undefined;
  const wanted = mcVersion?.trim();
  if (loader && wanted) return targetForLoader(loader.id, wanted);
  const { target: base } = await resolveModsContext(ctx);
  const resolved = loader ?? getLoaderById(base.loaderId)!;
  return targetForLoader(resolved.id, wanted || base.mcVersion);
}

export const resolveSelection = defineVerb(
  "mods.resolveSelection",
  async (args, ctx) => {
    const target = await resolveTarget(ctx, args.loaderId, args.mcVersion);
    const resolution = await resolveServerModSelection(
      getModProviderLookup(),
      args.modsEnv,
      target,
    );
    return {
      target: {
        mcVersion: target.mcVersion,
        loaderId: target.loaderId,
        loaderLabel: target.loaderLabel,
        loaderKind: target.loaderKind,
        installDir: target.installDir,
        loaders: [...target.loaders],
      },
      entries: resolution.entries.map((row) => ({
        entry: row.entry,
        project: row.project ? toWireProject(row.project) : null,
        version: row.version ? toWireVersion(row.version) : null,
      })),
      warnings: resolution.warnings,
      dependencies: resolution.dependencies.map((dep) => ({
        provider: dep.provider,
        projectId: dep.projectId,
        slug: dep.slug,
        title: dep.title,
        iconUrl: dep.iconUrl,
        description: dep.description,
        serverSide: dep.serverSide,
        clientSide: dep.clientSide,
        requiredBy: dep.requiredBy.map((r) => ({
          slug: r.slug,
          title: r.title,
          requestedVersionId: r.requestedVersionId,
          requestedVersionNumber: r.requestedVersionNumber,
        })),
        resolution: dep.resolution,
        suggestedVersion: dep.suggestedVersion
          ? toWireVersion(dep.suggestedVersion)
          : null,
        inSelection: dep.inSelection,
        conflict: dep.conflict,
      })),
    };
  },
);

export const getProject = defineVerb("mods.getProject", async (args, ctx) => {
  const client = getModProvider(args.provider);
  const { target } = await resolveModsContext(ctx);
  // Same loader-override semantics as mods.search: an explicit empty
  // array means "no filter" so the operator can pick any version, even
  // ones the active stack can't run (they'll just see the mismatch
  // badge on the version row).
  const loaders =
    args.loaders !== undefined ? args.loaders : target.loaders;
  const gameVersions =
    args.gameVersions !== undefined ? args.gameVersions : [target.mcVersion];
  const [project, filteredVersions] = await Promise.all([
    client.getProject(args.idOrSlug),
    client.listVersions(args.idOrSlug, { loaders, gameVersions }),
  ]);
  const versions =
    filteredVersions.length > 0 || gameVersions.length === 0
      ? filteredVersions
      : await client.listVersions(args.idOrSlug, { loaders });
  return {
    project: toWireProject(project),
    versions: versions.map(toWireVersion),
  };
});

export const apply = defineVerb("mods.apply", async (args, ctx) => {
  const selection = parseServerModsSelection(args.envValue);
  const canonical = serializeServerModsSelection(selection);
  if (canonical !== args.envValue.trim()) {
    throw new Error("server mods payload is not canonical");
  }

  // Refuse a selection whose provider can't actually deliver files: the
  // recreate resolves CurseForge pins to download URLs through the same
  // provider transport, so applying without one would fail the boot path.
  const missingProviders = await unavailableProviders(
    selection.entries.map((e) => e.provider),
  );
  if (missingProviders.length > 0) {
    throw new Error(
      `selection uses providers this beacon can't download from: ${missingProviders.join(", ")}. ` +
        "Register with the Atlas or set CF_API_KEY, or remove those mods first.",
    );
  }

  const lookup = getModProviderLookup();
  const { target } = await resolveModsContext(ctx);
  const catalog = await loadServerModCatalog(lookup, canonical);
  const resolved = new Map(
    catalog.entries.map((e) => [
      serverModKey(e.entry),
      { project: e.project, version: e.version },
    ] as const),
  );
  const serverUnsupportedDependencyIds =
    await resolveServerUnsupportedDependencyIds(lookup, selection, resolved);
  const validation = validateSelection(selection, resolved, target, {
    serverUnsupportedDependencyIds,
  });
  const blocking = validation.warnings.filter(isBlockingServerModWarning);
  if (blocking.length > 0 && !args.force) {
    throw new Error(
      `mod selection has blocking warnings: ${blocking.map((w) => w.kind).join(", ")}`,
    );
  }

  const executor = getExecutor();
  const result = executor.enqueue(
    "mods.apply",
    {
      envValue: canonical,
      reason: args.reason ?? null,
      delaySeconds: args.delaySeconds,
      warningMessage: args.warningMessage,
      force: args.force ?? false,
      warnings: validation.warnings,
    },
    {
      requestedByUserId: ctx.caller.userId,
      requestId: ctx.requestId,
    },
  );
  return {
    operationId: result.id,
    alreadyRunning: result.alreadyRunning,
  };
});

export const history = defineVerb("mods.history", async (args, ctx) => {
  const ops = listOperations(ctx.db, {
    kind: "mods.apply",
    limit: args.limit ?? 20,
  });

  // Resolve requester names in one query; argsJson/resultJson are
  // parsed loosely because they're handler-written JSON, not a schema.
  const userIds = [
    ...new Set(
      ops
        .map((op) => op.requestedByUserId)
        .filter((id): id is string => id !== null),
    ),
  ];
  const names = new Map<string, string>();
  if (userIds.length > 0) {
    for (const row of ctx.db
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(inArray(user.id, userIds))
      .all()) {
      names.set(row.id, row.name);
    }
  }

  return {
    applies: ops.map((op) => {
      const applyArgs = parseJsonObject(op.argsJson);
      const result = parseJsonObject(op.resultJson);
      const envValue = String(applyArgs?.envValue ?? "").trim();
      const selection = parseServerModsSelection(envValue);
      const backup = (result?.backup ?? null) as {
        fileName?: unknown;
        sizeBytes?: unknown;
      } | null;
      const reason = applyArgs?.reason;
      return {
        operationId: op.id,
        status: op.status,
        envValue,
        entries: selection.entries.map((entry) => ({
          provider: entry.provider,
          slug: entry.slug,
          versionId: entry.versionId,
        })),
        reason: typeof reason === "string" && reason ? reason : null,
        requestedBy: op.requestedByUserId
          ? names.get(op.requestedByUserId) ?? null
          : null,
        backup:
          backup && typeof backup.fileName === "string"
            ? {
                fileName: backup.fileName,
                sizeBytes:
                  typeof backup.sizeBytes === "number" ? backup.sizeBytes : 0,
              }
            : null,
        createdAt: op.createdAt.getTime(),
        endedAt: op.endedAt?.getTime() ?? null,
      };
    }),
  };
});

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

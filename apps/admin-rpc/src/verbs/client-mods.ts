// Client-side provider lookups for staging client-only extras (shaders,
// minimaps, …) into a loadout's client pack. The mirror of `mods.*`,
// which scopes to server-side Paper plugins. Deriving a pack from a
// loadout's existing server mods lives in `loadout.deriveClientPack`
// (verbs/loadouts.ts); these two verbs just search/resolve the client
// catalog so the shared ProjectBrowser can add extras.

import { defineVerb } from "./registry.js";
import { isClientPackLoader, type ClientPackLoader } from "@beacon/shared/client-pack";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { parseMinecraftReleaseVersion } from "@beacon/shared/minecraft-version";
import { resolveEffectiveLoader } from "@beacon/shared/server-loader";
import { parseModrinthProjectsEnv } from "@beacon/shared/server-mods-service";
import {
  getModProvider,
  getModProviderLookup,
} from "../lib/mod-providers.js";
import { getLiveContainerEnv } from "../lib/live-container-env.js";
import { toWireProject, toWireVersion } from "../lib/provider-wire.js";
import {
  resolveClientDependencies,
  targetForClientLoader,
} from "../lib/client-pack-deps.js";
import { resolveServerModSelection } from "../lib/server-mod-resolver.js";

// Loader facets for the client loaders we support. Used as the default
// search filter when no loader is supplied.
const CLIENT_LOADER_FILTER = ["fabric", "quilt", "neoforge", "forge"];

export const searchClientMods = defineVerb("clientMods.search", async (args, ctx) => {
  const client = getModProvider(args.provider);
  // "Show all" lifts the loader/MC and client_side facets together, so an
  // operator can find a server-classified library the client loader still needs
  // (e.g. Lithostitched) that the default filter hides. Otherwise default to
  // the loadout's client loader + version.
  const gameVersions = args.includeAllSides
    ? undefined
    : [
        args.mcVersion?.trim()
          ? requireExplicitMcVersion(args.mcVersion)
          : (await resolveServerContext(ctx)).mcVersion,
      ];
  const result = await client.searchProjects({
    query: args.query,
    limit: args.limit ?? 20,
    loaders: args.loader
      ? [args.loader]
      : args.includeAllSides
        ? undefined
        : CLIENT_LOADER_FILTER,
    gameVersions,
    sort: args.sort,
    categories: args.categories,
    clientSide: args.includeAllSides ? undefined : ["required", "optional"],
    projectTypes: ["mod"],
  });
  return {
    hits: result.hits.map(toWireProject),
    total: result.total,
  };
});

export const getClientProject = defineVerb(
  "clientMods.getProject",
  async (args) => {
    const client = getModProvider(args.provider);
    const [project, versions] = await Promise.all([
      client.getProject(args.idOrSlug),
      client.listVersions(args.idOrSlug, {
        loaders: args.loader ? [args.loader] : CLIENT_LOADER_FILTER,
      }),
    ]);
    return {
      project: toWireProject(project),
      versions: versions.map(toWireVersion),
    };
  },
);

export const resolveClientPackDependencies = defineVerb(
  "clientMods.resolveDependencies",
  async (args) => {
    const target = targetForClientLoader(
      args.loader,
      requireExplicitMcVersion(args.mcVersion),
    );
    // Reuse the shared required-dependency closure and propose every resolvable
    // required dependency for the pack — including loader-required libraries
    // (e.g. Lithostitched) that have no client function but without which the
    // mod loader refuses to launch.
    const resolution = await resolveServerModSelection(
      getModProviderLookup(),
      args.modsEnv,
      target,
    );
    const stagedSlugs = new Set(
      parseModrinthProjectsEnv(args.modsEnv).entries.map((e) =>
        e.slug.toLowerCase(),
      ),
    );
    return {
      dependencies: resolveClientDependencies(resolution, {
        skipSlugs: stagedSlugs,
      }),
    };
  },
);

// Resolves the (mcVersion, client loader) the client search defaults to
// from the server's own config. Precedence mirrors `mods.resolveModsContext`:
// managed override → live container env → .env fallback. The loader is the
// server's loader when it is itself a client loader (Fabric/Quilt/Forge/
// NeoForge), else Fabric — a Paper/Vanilla server has no client equivalent.
async function resolveServerContext(ctx: {
  db: Parameters<typeof getManagedEnv>[0];
}): Promise<{ mcVersion: string; loader: ClientPackLoader }> {
  const managed = getManagedEnv(ctx.db);
  const live = await getLiveContainerEnv();
  const mcVersion = requireExplicitMcVersion(
    managed.VERSION ?? live.VERSION ?? process.env.MC_VERSION,
  );
  const serverLoader = resolveEffectiveLoader(managed, live);
  const loader: ClientPackLoader = isClientPackLoader(serverLoader.id)
    ? serverLoader.id
    : "fabric";
  return { mcVersion, loader };
}

function requireExplicitMcVersion(raw: string | undefined): string {
  const version = raw?.trim();
  if (!version || parseMinecraftReleaseVersion(version) === null) {
    throw new Error("MC_VERSION must be set to an explicit Minecraft release.");
  }
  return version;
}

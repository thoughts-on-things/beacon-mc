/**
 * The provider-generic core of the launcher's "add your own mods" flow:
 * search a catalog, then resolve a pick into install-ready entries — the
 * pick plus the transitive closure of its REQUIRED dependencies (skipping
 * the closure is exactly what makes a launch die with "missing
 * <dependency>", e.g. most Fabric mods hard-require Fabric API).
 *
 * Each provider supplies its shared `ModProvider` client and a
 * `fileUsable` predicate (Modrinth files must carry both hashes;
 * CurseForge publishes SHA-1 only). Everything else — version ranking,
 * the breadth-first dependency walk, the runaway guard — is identical, so
 * it lives once here.
 */
import {
  clientModEntryFromProvider,
  type ClientModEntry,
} from "@beacon/shared/client-pack";
import type {
  ModProvider,
  ProviderProjectSummary,
  ProviderVersion,
} from "@beacon/shared/mod-provider";

import type {
  AddonProvider,
  CompatibleAddonVersion,
  ResolvedAddon,
} from "../addon-provider";
import { AddonResolveError } from "../addon-provider-error";
import { labelLoader } from "../server-visual";

type ProviderFile = ProviderVersion["files"][number];

/** Rank a mod's versions so the newest stable one wins: release over
 *  pre-release, then most-recently published. */
function versionRank(v: ProviderVersion): number {
  return v.versionType === "release" ? 2 : v.versionType === "beta" ? 1 : 0;
}

function compareVersions(a: ProviderVersion, b: ProviderVersion): number {
  const rank = versionRank(b) - versionRank(a);
  return rank !== 0 ? rank : b.publishedAt.localeCompare(a.publishedAt);
}

/** Runaway guard: a client add-on's required-dependency closure is normally
 *  0-2 mods (a library like Fabric API); past this something is wrong. */
const MAX_DEPENDENCY_CLOSURE = 20;

function requiredDeps(version: ProviderVersion) {
  return version.dependencies.filter((d) => d.dependencyType === "required");
}

export function makeAddonProvider(opts: {
  id: AddonProvider["id"];
  label: string;
  client: () => ModProvider;
  /** Whether a version file carries everything a trust-gated install
   *  needs. SHA-1 + URL + size always; SHA-512 only where the provider
   *  publishes one. */
  fileUsable: (file: ProviderFile) => boolean;
}): AddonProvider {
  const { id, label, client, fileUsable } = opts;

  /** Pick the best version of a project compatible with the server's
   *  loader + MC version and snapshot its primary file. Null when nothing
   *  compatible has a usable file. */
  async function pickBestVersion(
    idOrSlug: string,
    loader: string,
    mcVersion: string,
  ): Promise<{ version: ProviderVersion; file: ProviderFile } | null> {
    const versions = await client().listVersions(idOrSlug, {
      loaders: loader ? [loader] : undefined,
      gameVersions: mcVersion ? [mcVersion] : undefined,
    });
    for (const version of [...versions].sort(compareVersions)) {
      const file = version.files.find((candidate) => candidate.primary) ?? version.files[0];
      if (file && file.url && file.sizeBytes > 0 && fileUsable(file)) {
        return { version, file };
      }
    }
    return null;
  }

  async function compatibleVersions(
    mod: ClientModEntry,
    loader: string,
    mcVersion: string,
  ): Promise<CompatibleAddonVersion[]> {
    const versions = await client().listVersions(mod.projectId || mod.slug, {
      loaders: loader ? [loader] : undefined,
      gameVersions: mcVersion ? [mcVersion] : undefined,
    });
    return [...versions].sort(compareVersions).flatMap((version) => {
      const file = version.files.find((candidate) => candidate.primary) ?? version.files[0];
      if (!file || !file.url || file.sizeBytes <= 0 || !fileUsable(file)) return [];
      return [{
        entry: toEntry(
          {
            projectId: mod.projectId,
            slug: mod.slug,
            title: mod.title,
            iconUrl: mod.iconUrl,
          },
          { version, file },
          mod.reason,
        ),
        versionType: version.versionType,
        gameVersions: version.gameVersions,
        publishedAt: version.publishedAt,
      }];
    });
  }

  function toEntry(
    project: {
      projectId: string;
      slug: string;
      title: string;
      iconUrl: string | null;
    },
    picked: { version: ProviderVersion; file: ProviderFile },
    reason: string,
  ): ClientModEntry {
    return clientModEntryFromProvider({
      project: { provider: id, ...project },
      version: {
        versionId: picked.version.versionId,
        versionNumber: picked.version.versionNumber,
      },
      file: {
        filename: picked.file.filename,
        url: picked.file.url,
        hashSha1: picked.file.hashSha1,
        hashSha512: picked.file.hashSha512,
        sizeBytes: picked.file.sizeBytes,
      },
      // A player-added mod always installs (it's an explicit choice), so
      // it's never an opt-out-able "optional" in the pack sense.
      required: true,
      reason,
    });
  }

  async function resolveDependencyClosure(input: {
    rootTitle: string;
    rootProjectId: string;
    rootVersion: ProviderVersion;
    loader: string;
    mcVersion: string;
    coveredProjectIds?: ReadonlySet<string>;
  }): Promise<ClientModEntry[]> {
    const visited = new Set<string>([
      input.rootProjectId,
      ...(input.coveredProjectIds ?? []),
    ]);
    const queue = requiredDeps(input.rootVersion).map((ref) => ({
      ref,
      requiredBy: input.rootTitle,
    }));
    const dependencies: ClientModEntry[] = [];
    while (queue.length > 0) {
      const { ref, requiredBy } = queue.shift()!;
      const projectId =
        ref.projectId ??
        (ref.versionId ? (await client().getVersion(ref.versionId)).projectId : null);
      if (!projectId || visited.has(projectId)) continue;
      visited.add(projectId);
      if (dependencies.length >= MAX_DEPENDENCY_CLOSURE) {
        throw new AddonResolveError(
          `${input.rootTitle} pulls in too many required dependencies to install automatically.`,
        );
      }

      const project = await client().getProject(projectId);
      const depPicked = await pickBestVersion(projectId, input.loader, input.mcVersion);
      if (!depPicked) {
        throw new AddonResolveError(
          `${input.rootTitle} requires ${project.title}, which has no ` +
            `${labelLoader(input.loader)} ${input.mcVersion} build — installing it would break the launch.`,
        );
      }
      dependencies.push(
        toEntry(
          {
            projectId: project.projectId,
            slug: project.slug,
            title: project.title,
            iconUrl: project.iconUrl,
          },
          depPicked,
          `Required by ${requiredBy}`,
        ),
      );
      queue.push(
        ...requiredDeps(depPicked.version).map((depRef) => ({
          ref: depRef,
          requiredBy: project.title,
        })),
      );
    }
    return dependencies;
  }

  return {
    id,
    label,

    /** Client-side mods only, "mod" project type. Projects the SERVER must
     *  also run (`server_side: required`) are excluded where the provider
     *  has side metadata — installing one against a server that doesn't
     *  have it fails the join, and a player can't fix that from the
     *  launcher. Providers without side metadata (CurseForge) ignore the
     *  side facets and return everything. */
    async search(input): Promise<ProviderProjectSummary[]> {
      const result = await client().searchProjects({
        query: input.query,
        projectTypes: ["mod"],
        loaders: input.loader ? [input.loader] : undefined,
        gameVersions: input.mcVersion ? [input.mcVersion] : undefined,
        clientSide: ["required", "optional"],
        serverSide: ["optional", "unsupported", "unknown"],
        limit: 20,
      });
      return result.hits;
    },

    async listCompatibleVersions(input) {
      return compatibleVersions(input.mod, input.loader, input.mcVersion);
    },

    async resolveVersionDependencies(input) {
      const version = await client().getVersion(input.versionId);
      if (
        (input.loader && !version.loaders.includes(input.loader)) ||
        (input.mcVersion && !version.gameVersions.includes(input.mcVersion))
      ) {
        throw new AddonResolveError(
          `${input.mod.title} ${version.versionNumber} is not compatible with ` +
            `${labelLoader(input.loader)} ${input.mcVersion}.`,
        );
      }
      return resolveDependencyClosure({
        rootTitle: input.mod.title,
        rootProjectId: input.mod.projectId,
        rootVersion: version,
        loader: input.loader,
        mcVersion: input.mcVersion,
        coveredProjectIds: input.coveredProjectIds,
      });
    },

    async resolveForInstall(input): Promise<ResolvedAddon | null> {
      const picked = await pickBestVersion(
        input.project.slug || input.project.projectId,
        input.loader,
        input.mcVersion,
      );
      if (!picked) return null;

      const entry = toEntry(
        {
          projectId: input.project.projectId,
          slug: input.project.slug,
          title: input.project.title,
          iconUrl: input.project.iconUrl,
        },
        picked,
        "",
      );

      const dependencies = await resolveDependencyClosure({
        rootTitle: input.project.title,
        rootProjectId: input.project.projectId,
        rootVersion: picked.version,
        loader: input.loader,
        mcVersion: input.mcVersion,
        coveredProjectIds: input.coveredProjectIds,
      });

      return { entry, dependencies };
    },
  };
}

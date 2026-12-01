// The `custom` ModProvider: the operator's own library of jars, read from
// the settings store, presented through the same contract as Modrinth and
// CurseForge so selections, validation, history and the updates panel
// treat custom mods like any other provider's (see custom-mods.ts).
//
// It never touches the network: fetching new versions is an explicit
// operator action (`customMods.add` / `customMods.refresh`).

import {
  customModToProviderProject,
  customModToProviderVersion,
  describeCustomModSpec,
  type CustomModSource,
} from "@beacon/shared/custom-mods";
import { getCustomModSources } from "@beacon/shared/custom-mods-service";
import {
  ModProviderNotFoundError,
  type ModProvider,
  type ProviderProjectSummary,
  type ProviderSearchInput,
  type ProviderSearchResult,
  type ProviderVersion,
} from "@beacon/shared/mod-provider";

import type { DB } from "../db/client.js";

let boundDb: DB | null = null;

// Called once at boot: `getModProvider` is synchronous and db-less, so the
// custom provider reads through this binding.
export function bindCustomModsDb(db: DB): void {
  boundDb = db;
}

function sources(): CustomModSource[] {
  if (!boundDb) throw new Error("custom mods store is not initialised");
  return getCustomModSources(boundDb);
}

function matchesLoaders(
  loaders: readonly string[],
  filter: readonly string[] | undefined,
): boolean {
  // Unknown loaders (no metadata) never filter a custom jar out.
  if (!filter || filter.length === 0 || loaders.length === 0) return true;
  const wanted = new Set(filter.map((l) => l.toLowerCase()));
  return loaders.some((l) => wanted.has(l.toLowerCase()));
}

export class CustomModProvider implements ModProvider {
  readonly id = "custom" as const;

  constructor(private readonly load: () => CustomModSource[] = sources) {}

  async searchProjects(input: ProviderSearchInput): Promise<ProviderSearchResult> {
    const query = input.query.trim().toLowerCase();
    const all = this.load()
      .filter(
        (s) =>
          !query ||
          s.name.toLowerCase().includes(query) ||
          s.id.includes(query) ||
          describeCustomModSpec(s.spec).toLowerCase().includes(query),
      )
      .filter((s) => matchesLoaders(s.versions[0]?.metadata.loaders ?? [], input.loaders))
      .sort((a, b) =>
        input.sort === "updated"
          ? b.updatedAt.localeCompare(a.updatedAt)
          : a.name.localeCompare(b.name),
      );
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 20;
    return {
      hits: all.slice(offset, offset + limit).map(customModToProviderProject),
      total: all.length,
      limit,
      offset,
    };
  }

  async getProject(idOrSlug: string): Promise<ProviderProjectSummary> {
    const source = this.load().find((s) => s.id === idOrSlug.toLowerCase());
    if (!source) throw new ModProviderNotFoundError(`custom/${idOrSlug}`);
    return customModToProviderProject(source);
  }

  async listVersions(
    idOrSlug: string,
    filter?: { loaders?: readonly string[]; gameVersions?: readonly string[] },
  ): Promise<ProviderVersion[]> {
    const source = this.load().find((s) => s.id === idOrSlug.toLowerCase());
    if (!source) throw new ModProviderNotFoundError(`custom/${idOrSlug}`);
    // Game versions are never filtered: jars declare ranges, not lists.
    return source.versions
      .filter((v) => matchesLoaders(v.metadata.loaders, filter?.loaders))
      .map((v) => customModToProviderVersion(source, v));
  }

  async getVersion(versionId: string): Promise<ProviderVersion> {
    for (const source of this.load()) {
      const version = source.versions.find((v) => v.versionId === versionId);
      if (version) return customModToProviderVersion(source, version);
    }
    throw new ModProviderNotFoundError(`custom version ${versionId}`);
  }

  async resolveProjects(
    idsOrSlugs: readonly string[],
  ): Promise<Map<string, ProviderProjectSummary | null>> {
    const all = this.load();
    const out = new Map<string, ProviderProjectSummary | null>();
    for (const key of idsOrSlugs) {
      const source = all.find((s) => s.id === key.toLowerCase());
      out.set(key, source ? customModToProviderProject(source) : null);
    }
    return out;
  }

  invalidate(): void {
    // Reads straight from the store; nothing cached.
  }
}

let singleton: CustomModProvider | null = null;

export function getCustomModProvider(): CustomModProvider {
  singleton ??= new CustomModProvider();
  return singleton;
}

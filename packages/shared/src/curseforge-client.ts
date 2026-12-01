// Typed CurseForge Core API client (api.curseforge.com/v1), the second
// `ModProvider` implementation. Reuses the shared ProviderHttp core
// (single-flight + TTL cache, retry/backoff) and keeps only the API
// mapping here. Requires an API key (free, from the CurseForge for
// Studios console) sent as `x-api-key`; the admin-rpc factory only
// registers this client when one is configured.
//
// Normalization notes — where CurseForge's model diverges from the
// canonical vocabulary (see mod-provider.ts) and how we bridge it:
//
//   - Identity is numeric. `projectId`/`versionId` are stringified mod
//     and file ids. Slugs exist and are what operators see; id-or-slug
//     inputs resolve slugs through a cached search.
//   - No side metadata. `serverSide`/`clientSide` are always "unknown":
//     side-based search filters can't be expressed and are ignored.
//   - Files carry SHA-1 + MD5 only (no SHA-512), and `downloadUrl` is
//     NULL when the author opted out of third-party distribution. Such
//     files can't be installed by ANYONE via the API (itzg included), so
//     they're dropped here; a project whose every file is opted out
//     simply lists no versions.
//   - `file.gameVersions` mixes Minecraft versions, loader names, and
//     environment tags ("Client"/"Server") in one array; we split it.
//   - Dependencies name a mod id but never pin a file id → versionId is
//     always null (the resolver picks the best compatible build).
//   - Categories filter by numeric id; the curated registry slugs are
//     resolved lazily against /categories and unknown slugs are dropped.

import {
  type ModProvider,
  type ModProviderFetcher,
  type ProviderDependencyRef,
  type ProviderProjectSummary,
  type ProviderSearchInput,
  type ProviderSearchResult,
  type ProviderSearchSort,
  type ProviderVersion,
} from "./mod-provider.js";
import { ModProviderNotFoundError } from "./mod-provider.js";
import { ProviderHttp } from "./provider-http.js";

export type CurseForgeClientOptions = {
  apiKey: string;
  baseUrl?: string;
  userAgent?: string;
  cacheTtlMs?: number;
  requestTimeoutMs?: number;
  maxRetries?: number;
  fetcher?: ModProviderFetcher;
  now?: () => number;
};

const DEFAULT_BASE_URL = "https://api.curseforge.com/v1";
const DEFAULT_USER_AGENT = "Beacon (https://beacon-mc.io)";

// CurseForge's game id for Minecraft (Java Edition).
const GAME_ID = 432;

// Project classes ("sections") within Minecraft. Search runs against ONE
// class; `classForSearch` picks it from the requested project types +
// loader facets.
const CLASS_IDS: Record<string, number> = {
  mod: 6,
  plugin: 5,
  resourcepack: 12,
  shader: 6552,
  datapack: 6945,
  modpack: 4471,
};
const CLASS_TO_PROJECT_TYPE = new Map<number, string>(
  Object.entries(CLASS_IDS).map(([type, id]) => [id, type]),
);

// ModLoaderType enum (search param + latestFilesIndexes.modLoader).
const LOADER_IDS: Record<string, number> = {
  forge: 1,
  cauldron: 2,
  liteloader: 3,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
};
const LOADER_NAMES = new Map<number, string>(
  Object.entries(LOADER_IDS).map(([name, id]) => [id, name]),
);

// Loader facets that mean "Bukkit-family plugin server" — those search
// class 5 (bukkit-plugins) and carry no ModLoaderType.
const PLUGIN_FACETS = new Set(["paper", "spigot", "bukkit", "purpur", "folia"]);

// ModsSearchSortField values for the normalized sort vocabulary.
// "follows" has no equivalent; the registry's `sorts` hides it from the
// UI and we fall back to popularity if it arrives anyway.
const SORT_FIELDS: Record<ProviderSearchSort, number> = {
  relevance: 2, // Popularity
  downloads: 6, // TotalDownloads
  follows: 2,
  newest: 11, // ReleasedDate
  updated: 3, // LastUpdated
};

// Strings in `file.gameVersions` that are neither a Minecraft version
// nor a loader: environment/edition tags we drop from both lists.
const VERSION_TAG_NOISE = new Set(["client", "server", "java", "bedrock"]);

export class CurseForgeClient implements ModProvider {
  public readonly id = "curseforge" as const;

  private readonly http: ProviderHttp;

  constructor(options: CurseForgeClientOptions) {
    this.http = new ProviderHttp({
      baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
      label: "curseforge",
      // CurseForge fronts the API with a WAF that can reject UA-less
      // clients, so always identify ourselves alongside the key.
      headers: {
        "x-api-key": options.apiKey,
        "User-Agent": options.userAgent ?? DEFAULT_USER_AGENT,
      },
      cacheTtlMs: options.cacheTtlMs,
      requestTimeoutMs: options.requestTimeoutMs,
      maxRetries: options.maxRetries,
      fetcher: options.fetcher,
      now: options.now,
    });
  }

  async searchProjects(input: ProviderSearchInput): Promise<ProviderSearchResult> {
    const classId = classForSearch(input);
    const params = new URLSearchParams();
    params.set("gameId", String(GAME_ID));
    params.set("classId", String(classId));
    params.set("searchFilter", input.query);
    params.set("pageSize", String(input.limit ?? 20));
    if (input.offset && input.offset > 0) {
      params.set("index", String(input.offset));
    }
    params.set("sortField", String(SORT_FIELDS[input.sort ?? "relevance"]));
    params.set("sortOrder", "desc");
    const loaderId = firstLoaderId(input.loaders);
    if (loaderId !== null) {
      params.set("modLoaderType", String(loaderId));
    }
    const gameVersion = input.gameVersions?.[0];
    if (gameVersion) {
      params.set("gameVersion", gameVersion);
    }
    if (input.categories && input.categories.length > 0) {
      const ids = await this.resolveCategoryIds(classId, input.categories);
      if (ids.length === 1) {
        params.set("categoryId", String(ids[0]));
      } else if (ids.length > 1) {
        params.set("categoryIds", JSON.stringify(ids));
      }
    }
    // `serverSide`/`clientSide` filters are silently ignored: CurseForge
    // has no side metadata to filter on.

    const raw = await this.http.get<CfPage<CfMod[]>>(
      `/mods/search?${params.toString()}`,
    );
    return {
      hits: (raw.data ?? []).map(normalizeMod),
      total: raw.pagination?.totalCount ?? raw.data?.length ?? 0,
      limit: raw.pagination?.pageSize ?? input.limit ?? 20,
      offset: raw.pagination?.index ?? input.offset ?? 0,
    };
  }

  async getProject(idOrSlug: string): Promise<ProviderProjectSummary> {
    const mod = await this.getMod(idOrSlug);
    return normalizeMod(mod);
  }

  async listVersions(
    idOrSlug: string,
    filter: { loaders?: readonly string[]; gameVersions?: readonly string[] } = {},
  ): Promise<ProviderVersion[]> {
    const mod = await this.getMod(idOrSlug);
    const params = new URLSearchParams();
    params.set("pageSize", "50");
    const loaderId = firstLoaderId(filter.loaders);
    if (loaderId !== null) {
      params.set("modLoaderType", String(loaderId));
    }
    const gameVersion = filter.gameVersions?.[0];
    if (gameVersion) {
      params.set("gameVersion", gameVersion);
    }
    const raw = await this.http.get<CfPage<CfFile[]>>(
      `/mods/${mod.id}/files?${params.toString()}`,
    );
    return (raw.data ?? [])
      .map(normalizeFile)
      .filter((v): v is ProviderVersion => v !== null);
  }

  async getVersion(versionId: string): Promise<ProviderVersion> {
    const fileId = Number(versionId);
    if (!Number.isInteger(fileId)) {
      throw new ModProviderNotFoundError(`curseforge file ${versionId}`);
    }
    // Bulk endpoint so we don't need the owning mod id.
    const raw = await this.http.post<{ data?: CfFile[] }>("/mods/files", {
      fileIds: [fileId],
    });
    const version = raw.data?.[0] ? normalizeFile(raw.data[0]) : null;
    if (!version) {
      throw new ModProviderNotFoundError(`curseforge file ${versionId}`);
    }
    return version;
  }

  async resolveProjects(
    idsOrSlugs: readonly string[],
  ): Promise<Map<string, ProviderProjectSummary | null>> {
    const dedup = [...new Set(idsOrSlugs.filter((s) => s.trim().length > 0))];
    const results = await Promise.all(
      dedup.map(async (key) => {
        try {
          const project = await this.getProject(key);
          return [key, project] as const;
        } catch (err) {
          if (err instanceof ModProviderNotFoundError) {
            return [key, null] as const;
          }
          throw err;
        }
      }),
    );
    return new Map(results);
  }

  invalidate(path?: string): void {
    this.http.invalidate(path);
  }

  // ---- id/slug + category resolution ----

  private async getMod(idOrSlug: string): Promise<CfMod> {
    if (/^\d+$/.test(idOrSlug)) {
      const raw = await this.http.get<{ data: CfMod }>(`/mods/${idOrSlug}`);
      return raw.data;
    }
    // Slug lookup: the search endpoint's `slug` filter. A slug is only
    // unique within a class, so match exactly and prefer the mod class.
    const params = new URLSearchParams();
    params.set("gameId", String(GAME_ID));
    params.set("slug", idOrSlug);
    const raw = await this.http.get<CfPage<CfMod[]>>(
      `/mods/search?${params.toString()}`,
    );
    const wanted = idOrSlug.toLowerCase();
    const matches = (raw.data ?? []).filter(
      (m) => (m.slug ?? "").toLowerCase() === wanted,
    );
    const best =
      matches.find((m) => m.classId === CLASS_IDS.mod) ?? matches[0] ?? null;
    if (!best) throw new ModProviderNotFoundError(`curseforge mod ${idOrSlug}`);
    return best;
  }

  // slug → numeric category id for one class, resolved against the live
  // category list (cached by the HTTP layer). Unknown slugs drop out so a
  // stale curated slug degrades to "no filter" instead of erroring.
  private async resolveCategoryIds(
    classId: number,
    slugs: readonly string[],
  ): Promise<number[]> {
    let categories: CfCategory[];
    try {
      const raw = await this.http.get<{ data?: CfCategory[] }>(
        `/categories?gameId=${GAME_ID}&classId=${classId}`,
      );
      categories = raw.data ?? [];
    } catch {
      return [];
    }
    const bySlug = new Map(
      categories.map((c) => [(c.slug ?? "").toLowerCase(), c.id] as const),
    );
    const ids: number[] = [];
    for (const slug of slugs) {
      const id = bySlug.get(slug.toLowerCase());
      if (id !== undefined) ids.push(id);
    }
    return ids;
  }
}

// ---- Search-class selection ----

// Pick the single class a search runs against. Loader facets win: a
// Bukkit-family target searches plugins even when the caller also allows
// "mod" (the mods.search verb passes ["plugin","mod"] for Paper servers,
// where CurseForge cleanly separates the two).
function classForSearch(input: ProviderSearchInput): number {
  const loaders = (input.loaders ?? []).map((l) => l.toLowerCase());
  if (loaders.some((l) => PLUGIN_FACETS.has(l))) return CLASS_IDS.plugin!;
  if (loaders.some((l) => l in LOADER_IDS)) return CLASS_IDS.mod!;
  for (const type of input.projectTypes ?? []) {
    const id = CLASS_IDS[type];
    if (id !== undefined && type !== "plugin") return id;
  }
  return CLASS_IDS.mod!;
}

function firstLoaderId(loaders: readonly string[] | undefined): number | null {
  for (const loader of loaders ?? []) {
    const id = LOADER_IDS[loader.toLowerCase()];
    if (id !== undefined) return id;
  }
  return null;
}

// ---- Normalizers ----

function normalizeMod(raw: CfMod): ProviderProjectSummary {
  const loaders = new Set<string>();
  const gameVersions = new Set<string>();
  for (const index of raw.latestFilesIndexes ?? []) {
    if (index.gameVersion) gameVersions.add(index.gameVersion);
    const loader = LOADER_NAMES.get(index.modLoader ?? -1);
    if (loader) loaders.add(loader);
  }
  const screenshots = raw.screenshots ?? [];
  return {
    provider: "curseforge",
    projectId: String(raw.id),
    slug: raw.slug ?? String(raw.id),
    title: raw.name ?? raw.slug ?? String(raw.id),
    description: raw.summary ?? "",
    // Full descriptions come from a separate endpoint and are HTML, not
    // markdown; the UI falls back to summary + the external page link.
    bodyMarkdown: null,
    projectType: CLASS_TO_PROJECT_TYPE.get(raw.classId ?? -1) ?? "mod",
    loaders: [...loaders],
    gameVersions: [...gameVersions],
    categories: (raw.categories ?? [])
      .map((c) => c.slug ?? "")
      .filter((s) => s.length > 0),
    iconUrl: raw.logo?.thumbnailUrl ?? raw.logo?.url ?? null,
    featuredImage: screenshots[0]?.url ?? null,
    gallery: screenshots.map((s) => ({
      url: s.url,
      featured: false,
      title: s.title ?? null,
      description: s.description ?? null,
    })),
    author: raw.authors?.[0]?.name ?? null,
    license: null,
    serverSide: "unknown",
    clientSide: "unknown",
    downloads: raw.downloadCount ?? 0,
    followers: raw.thumbsUpCount ?? 0,
    latestVersionId: raw.latestFilesIndexes?.[0]?.fileId
      ? String(raw.latestFilesIndexes[0]!.fileId)
      : null,
    updatedAt: raw.dateModified ?? raw.dateReleased ?? "",
  };
}

// A file whose downloadUrl is null (author opted out of API
// distribution) can't be installed by any client — including itzg on the
// server — so it normalizes to null and drops out of version lists.
function normalizeFile(raw: CfFile): ProviderVersion | null {
  if (!raw.downloadUrl) return null;
  const loaders: string[] = [];
  const gameVersions: string[] = [];
  for (const value of raw.gameVersions ?? []) {
    const lower = value.toLowerCase();
    if (lower in LOADER_IDS) {
      loaders.push(lower);
    } else if (VERSION_TAG_NOISE.has(lower)) {
      // environment/edition tag — neither list
    } else if (/^\d+(\.\d+)*(-.+)?$/.test(value)) {
      gameVersions.push(value);
    }
    // Anything else ("1.21.1-Snapshot", odd tags) is dropped rather than
    // misfiled as a loader.
  }
  const sha1 =
    (raw.hashes ?? []).find((h) => h.algo === 1)?.value ?? "";
  return {
    provider: "curseforge",
    versionId: String(raw.id),
    projectId: String(raw.modId),
    name: raw.displayName ?? raw.fileName ?? String(raw.id),
    versionNumber: raw.displayName ?? raw.fileName ?? String(raw.id),
    versionType:
      raw.releaseType === 3 ? "alpha" : raw.releaseType === 2 ? "beta" : "release",
    loaders,
    gameVersions,
    changelog: null,
    files: [
      {
        hashSha1: sha1,
        // CurseForge publishes SHA-1 + MD5 only; the pack pipeline
        // treats SHA-512 as optional (SHA-1 is what install verification
        // uses).
        hashSha512: "",
        url: raw.downloadUrl,
        filename: raw.fileName ?? "",
        primary: true,
        sizeBytes: raw.fileLength ?? 0,
      },
    ],
    dependencies: (raw.dependencies ?? [])
      .map(normalizeDependency)
      .filter((d): d is ProviderDependencyRef => d !== null),
    publishedAt: raw.fileDate ?? "",
    downloads: raw.downloadCount ?? 0,
  };
}

// FileRelationType → the canonical dependency vocabulary. Tool(4) has no
// install-time meaning and maps to optional; Include(6) ships inside the
// jar like an embedded library.
function normalizeDependency(raw: CfDependency): ProviderDependencyRef | null {
  if (!raw.modId) return null;
  const type =
    raw.relationType === 3
      ? "required"
      : raw.relationType === 5
        ? "incompatible"
        : raw.relationType === 1 || raw.relationType === 6
          ? "embedded"
          : "optional";
  return {
    projectId: String(raw.modId),
    versionId: null,
    dependencyType: type,
  };
}

// ---- Raw API shapes (CurseForge Core v1: kept tight to what we read) ----

type CfPage<T> = {
  data?: T;
  pagination?: {
    index?: number;
    pageSize?: number;
    resultCount?: number;
    totalCount?: number;
  };
};

type CfMod = {
  id: number;
  classId?: number;
  slug?: string;
  name?: string;
  summary?: string;
  downloadCount?: number;
  thumbsUpCount?: number;
  logo?: { url?: string | null; thumbnailUrl?: string | null } | null;
  screenshots?: Array<{
    url: string;
    title?: string | null;
    description?: string | null;
  }>;
  authors?: Array<{ name?: string }>;
  categories?: Array<{ id?: number; slug?: string }>;
  latestFilesIndexes?: Array<{
    gameVersion?: string;
    fileId?: number;
    modLoader?: number;
  }>;
  dateModified?: string;
  dateReleased?: string;
  allowModDistribution?: boolean | null;
};

type CfFile = {
  id: number;
  modId: number;
  displayName?: string;
  fileName?: string;
  releaseType?: number;
  fileDate?: string;
  fileLength?: number;
  downloadCount?: number;
  downloadUrl?: string | null;
  gameVersions?: string[];
  hashes?: Array<{ value: string; algo: number }>;
  dependencies?: CfDependency[];
};

type CfDependency = {
  modId?: number;
  relationType?: number;
};

type CfCategory = {
  id: number;
  slug?: string;
};

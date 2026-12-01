// Typed Modrinth API v2 client used by the admin mods catalog. Keeps two
// invariants the UX relies on:
//
//   1. Rate-limit aware. Modrinth allows 300 req/min per IP; we read
//      `X-RateLimit-Remaining` after every response and back off when the
//      remaining headroom drops below a floor so an admin tabbing through
//      search results never trips a 429.
//   2. Single-flight + TTL cache. Concurrent identical requests collapse
//      to one in-flight promise (same pattern as disk-usage), and the
//      result is cached for the TTL so re-rendering the catalog or
//      refreshing the page doesn't re-hit Modrinth.
//
// The client is shaped so admin-rpc owns the singleton (one cache, one
// User-Agent) and the web app never talks to Modrinth directly. All
// reachability flows through admin-rpc verbs.
//
// The provider-agnostic vocabulary (project/version/search types, the
// `ModProvider` contract, errors, fetcher shapes) lives in
// `mod-provider.ts`; this file is the Modrinth implementation plus
// `Modrinth*` aliases for the generic names so long-standing call sites
// keep reading naturally.

import {
  ModProviderError,
  ModProviderNotFoundError,
  ModProviderRateLimitedError,
  type ModProvider,
  type ModProviderFetcher,
  type ModProviderFetchInit,
  type ModProviderFetchResponse,
  type ProjectSide,
  type ProjectGalleryImage,
  type ProjectLicense,
  type ProviderDependencyRef,
  type ProviderProjectSummary,
  type ProviderSearchInput,
  type ProviderSearchResult,
  type ProviderSearchSort,
  type ProviderVersion,
  type ProviderVersionFile,
} from "./mod-provider.js";
import { ProviderHttp } from "./provider-http.js";

export type ModrinthSide = ProjectSide;
export type ModrinthGalleryImage = ProjectGalleryImage;
export type ModrinthLicense = ProjectLicense;
export type ModrinthProjectSummary = ProviderProjectSummary;
export type ModrinthVersionFile = ProviderVersionFile;
export type ModrinthVersion = ProviderVersion;
export type ModrinthDependencyRef = ProviderDependencyRef;
export type ModrinthSearchResult = ProviderSearchResult;
export type ModrinthSearchInput = ProviderSearchInput;
export type ModrinthSearchSort = ProviderSearchSort;

export type ModrinthFetcher = ModProviderFetcher;
export type ModrinthFetchInit = ModProviderFetchInit;
export type ModrinthFetchResponse = ModProviderFetchResponse;

export type ModrinthClientOptions = {
  baseUrl?: string;
  userAgent?: string;
  cacheTtlMs?: number;
  // When `X-RateLimit-Remaining` drops below this floor, the next request
  // sleeps until the rate-limit window resets. 30 leaves slack for parallel
  // catalog renders.
  rateLimitFloor?: number;
  // Timeout per request. Modrinth p50 is ~100ms; cap at 10s so admin UI
  // never feels frozen on a flaky network.
  requestTimeoutMs?: number;
  // Cap how many times a single .get() will retry on 429/503/5xx. The
  // backoff itself comes from Retry-After or an exponential fallback.
  maxRetries?: number;
  fetcher?: ModrinthFetcher;
  now?: () => number;
};

const DEFAULT_BASE_URL = "https://api.modrinth.com/v2";
const DEFAULT_USER_AGENT = "Beacon (https://beacon-mc.io)";
const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_RATE_FLOOR = 30;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 2;

// Errors thrown across the client surface inherit from the generic
// `ModProvider*` family so provider-agnostic callers can catch those,
// while Modrinth-aware code keeps switching on the `Modrinth*` names.
export class ModrinthError extends ModProviderError {
  constructor(message: string, detail?: { status?: number; body?: string }) {
    super(message, detail);
    this.name = "ModrinthError";
  }
}
export class ModrinthRateLimitedError extends ModProviderRateLimitedError {
  constructor(message: string, retryAfterMs: number) {
    super(message, retryAfterMs);
    this.name = "ModrinthRateLimitedError";
  }
}
export class ModrinthNotFoundError extends ModProviderNotFoundError {
  constructor(resource: string) {
    super(resource);
    this.name = "ModrinthNotFoundError";
  }
}

export class ModrinthClient implements ModProvider {
  public readonly id = "modrinth" as const;

  // The cache / rate-limit / retry machinery lives in the shared
  // ProviderHttp core; this class keeps only the Modrinth API mapping.
  private readonly http: ProviderHttp;

  constructor(options: ModrinthClientOptions = {}) {
    this.http = new ProviderHttp({
      baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
      label: "modrinth",
      headers: { "User-Agent": options.userAgent ?? DEFAULT_USER_AGENT },
      cacheTtlMs: options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
      rateLimitFloor: options.rateLimitFloor ?? DEFAULT_RATE_FLOOR,
      requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
      fetcher: options.fetcher,
      now: options.now,
      errors: {
        notFound: (resource) => new ModrinthNotFoundError(resource),
        rateLimited: (message, retryAfterMs) =>
          new ModrinthRateLimitedError(message, retryAfterMs),
        error: (message, detail) => new ModrinthError(message, detail),
      },
    });
  }

  async searchProjects(input: ModrinthSearchInput): Promise<ModrinthSearchResult> {
    const params = new URLSearchParams();
    params.set("query", input.query);
    params.set("limit", String(input.limit ?? 20));
    if (input.offset && input.offset > 0) {
      params.set("offset", String(input.offset));
    }
    if (input.sort) {
      params.set("index", input.sort);
    }
    const facets = buildFacets(input);
    if (facets.length > 0) {
      params.set("facets", JSON.stringify(facets));
    }
    const path = `/search?${params.toString()}`;
    const raw = await this.http.get<ModrinthSearchRaw>(path);
    return {
      hits: raw.hits.map(normalizeSearchHit),
      total: raw.total_hits ?? 0,
      limit: raw.limit ?? input.limit ?? 20,
      offset: raw.offset ?? input.offset ?? 0,
    };
  }

  async getProject(idOrSlug: string): Promise<ModrinthProjectSummary> {
    const path = `/project/${encodeURIComponent(idOrSlug)}`;
    const raw = await this.http.get<ModrinthProjectRaw>(path);
    return normalizeProject(raw);
  }

  async listVersions(
    idOrSlug: string,
    filter: { loaders?: readonly string[]; gameVersions?: readonly string[] } = {},
  ): Promise<ModrinthVersion[]> {
    const params = new URLSearchParams();
    if (filter.loaders && filter.loaders.length > 0) {
      params.set("loaders", JSON.stringify([...filter.loaders]));
    }
    if (filter.gameVersions && filter.gameVersions.length > 0) {
      params.set("game_versions", JSON.stringify([...filter.gameVersions]));
    }
    const qs = params.toString();
    const path = `/project/${encodeURIComponent(idOrSlug)}/version${qs ? `?${qs}` : ""}`;
    const raw = await this.http.get<ModrinthVersionRaw[]>(path);
    return raw.map(normalizeVersion);
  }

  async getVersion(versionId: string): Promise<ModrinthVersion> {
    const path = `/version/${encodeURIComponent(versionId)}`;
    const raw = await this.http.get<ModrinthVersionRaw>(path);
    return normalizeVersion(raw);
  }

  // Resolve a batch of project ids/slugs in one cached fan-out. Used by the
  // server-mods service to enrich an installed MODRINTH_PROJECTS list with
  // icons, names, and side metadata.
  async resolveProjects(
    idsOrSlugs: readonly string[],
  ): Promise<Map<string, ModrinthProjectSummary | null>> {
    const dedup = [...new Set(idsOrSlugs.filter((s) => s.trim().length > 0))];
    const results = await Promise.all(
      dedup.map(async (key) => {
        try {
          const project = await this.getProject(key);
          return [key, project] as const;
        } catch (err) {
          if (err instanceof ModrinthNotFoundError) {
            return [key, null] as const;
          }
          throw err;
        }
      }),
    );
    return new Map(results);
  }

  // Cache control surface for tests and manual cache busting from the
  // admin UI ("re-fetch metadata" button: future work).
  invalidate(path?: string): void {
    this.http.invalidate(path);
  }
}

// ---- Internal helpers ----

function buildFacets(input: ModrinthSearchInput): string[][] {
  const facets: string[][] = [];
  const projectTypes = input.projectTypes && input.projectTypes.length > 0
    ? input.projectTypes
    : ["plugin"];
  facets.push(projectTypes.map((t) => `project_type:${t}`));
  if (input.loaders && input.loaders.length > 0) {
    facets.push(input.loaders.map((l) => `categories:${l}`));
  }
  // A separate facet group so the selected categories AND with the loader
  // group (Modrinth lumps loaders and content categories into the same
  // `categories` facet key, but distinct groups are ANDed together).
  if (input.categories && input.categories.length > 0) {
    facets.push(input.categories.map((c) => `categories:${c}`));
  }
  if (input.gameVersions && input.gameVersions.length > 0) {
    facets.push(input.gameVersions.map((v) => `versions:${v}`));
  }
  if (input.serverSide && input.serverSide.length > 0) {
    facets.push(input.serverSide.map((s) => `server_side:${s}`));
  }
  if (input.clientSide && input.clientSide.length > 0) {
    facets.push(input.clientSide.map((s) => `client_side:${s}`));
  }
  return facets;
}

function normalizeSide(value: unknown): ModrinthSide {
  if (value === "required" || value === "optional" || value === "unsupported") {
    return value;
  }
  return "unknown";
}

function normalizeSearchHit(raw: ModrinthSearchHitRaw): ModrinthProjectSummary {
  const galleryUrls = raw.gallery ?? [];
  const featured = raw.featured_gallery ?? galleryUrls[0] ?? null;
  return {
    provider: "modrinth",
    projectId: raw.project_id,
    slug: raw.slug,
    title: raw.title,
    description: raw.description ?? "",
    bodyMarkdown: null,
    projectType: raw.project_type,
    loaders: raw.display_categories ?? raw.categories ?? [],
    gameVersions: raw.versions ?? [],
    categories: raw.categories ?? [],
    iconUrl: raw.icon_url ?? null,
    featuredImage: featured,
    gallery: galleryUrls.map((url) => ({
      url,
      featured: url === featured,
      title: null,
      description: null,
    })),
    author: raw.author ?? null,
    license: null,
    serverSide: normalizeSide(raw.server_side),
    clientSide: normalizeSide(raw.client_side),
    downloads: raw.downloads ?? 0,
    followers: raw.follows ?? 0,
    latestVersionId: raw.latest_version ?? null,
    updatedAt: raw.date_modified ?? raw.date_created ?? "",
  };
}

function normalizeProject(raw: ModrinthProjectRaw): ModrinthProjectSummary {
  const latest = raw.versions && raw.versions.length > 0
    ? raw.versions[raw.versions.length - 1] ?? null
    : null;
  const gallery = (raw.gallery ?? [])
    .slice()
    .sort((a, b) => (a.ordering ?? 0) - (b.ordering ?? 0))
    .map((g) => ({
      url: g.url,
      featured: Boolean(g.featured),
      title: g.title ?? null,
      description: g.description ?? null,
    }));
  const featured =
    gallery.find((g) => g.featured)?.url ?? gallery[0]?.url ?? null;
  return {
    provider: "modrinth",
    projectId: raw.id,
    slug: raw.slug,
    title: raw.title,
    description: raw.description ?? "",
    bodyMarkdown: raw.body ?? null,
    projectType: raw.project_type,
    loaders: raw.loaders ?? [],
    gameVersions: raw.game_versions ?? [],
    categories: raw.categories ?? [],
    iconUrl: raw.icon_url ?? null,
    featuredImage: featured,
    gallery,
    author: null,
    license: raw.license
      ? {
          id: raw.license.id ?? "",
          name: raw.license.name ?? raw.license.id ?? "",
          url: raw.license.url ?? null,
        }
      : null,
    serverSide: normalizeSide(raw.server_side),
    clientSide: normalizeSide(raw.client_side),
    downloads: raw.downloads ?? 0,
    followers: raw.followers ?? 0,
    latestVersionId: latest,
    updatedAt: raw.updated ?? raw.published ?? "",
  };
}

function normalizeVersion(raw: ModrinthVersionRaw): ModrinthVersion {
  const versionType: ModrinthVersion["versionType"] =
    raw.version_type === "release" || raw.version_type === "beta" || raw.version_type === "alpha"
      ? raw.version_type
      : "release";
  return {
    provider: "modrinth",
    versionId: raw.id,
    projectId: raw.project_id,
    name: raw.name,
    versionNumber: raw.version_number,
    versionType,
    loaders: raw.loaders ?? [],
    gameVersions: raw.game_versions ?? [],
    changelog: raw.changelog ?? null,
    files: (raw.files ?? []).map((f) => ({
      hashSha1: f.hashes?.sha1 ?? "",
      hashSha512: f.hashes?.sha512 ?? "",
      url: f.url,
      filename: f.filename,
      primary: Boolean(f.primary),
      sizeBytes: f.size ?? 0,
    })),
    dependencies: (raw.dependencies ?? []).map((d) => ({
      projectId: d.project_id ?? null,
      versionId: d.version_id ?? null,
      dependencyType:
        d.dependency_type === "required" ||
        d.dependency_type === "optional" ||
        d.dependency_type === "incompatible" ||
        d.dependency_type === "embedded"
          ? d.dependency_type
          : "optional",
    })),
    publishedAt: raw.date_published ?? "",
    downloads: raw.downloads ?? 0,
  };
}

// ---- Raw API shapes (Modrinth v2: kept tight to the fields we read) ----

type ModrinthSearchRaw = {
  hits: ModrinthSearchHitRaw[];
  offset?: number;
  limit?: number;
  total_hits?: number;
};

type ModrinthSearchHitRaw = {
  project_id: string;
  slug: string;
  title: string;
  description?: string;
  project_type: string;
  loaders?: string[];
  display_categories?: string[];
  categories?: string[];
  versions?: string[];
  icon_url?: string | null;
  server_side?: string;
  client_side?: string;
  downloads?: number;
  follows?: number;
  latest_version?: string;
  date_modified?: string;
  date_created?: string;
  author?: string;
  gallery?: string[];
  featured_gallery?: string | null;
};

type ModrinthProjectRaw = {
  id: string;
  slug: string;
  title: string;
  description?: string;
  body?: string | null;
  project_type: string;
  loaders?: string[];
  game_versions?: string[];
  categories?: string[];
  icon_url?: string | null;
  server_side?: string;
  client_side?: string;
  downloads?: number;
  followers?: number;
  versions?: string[];
  updated?: string;
  published?: string;
  license?: { id?: string; name?: string; url?: string | null } | null;
  gallery?: Array<{
    url: string;
    featured?: boolean;
    title?: string | null;
    description?: string | null;
    ordering?: number;
  }>;
};

type ModrinthVersionRaw = {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  version_type?: string;
  loaders?: string[];
  game_versions?: string[];
  changelog?: string | null;
  files?: Array<{
    url: string;
    filename: string;
    primary?: boolean;
    size?: number;
    hashes?: { sha1?: string; sha512?: string };
  }>;
  dependencies?: Array<{
    project_id?: string | null;
    version_id?: string | null;
    dependency_type?: string;
  }>;
  date_published?: string;
  downloads?: number;
};

// The wire normalizers (`toWireProject` / `toWireVersion`) moved to
// `mod-provider.ts` with the generic types; re-exported here so existing
// imports keep working.
export { toWireProject, toWireVersion } from "./mod-provider.js";

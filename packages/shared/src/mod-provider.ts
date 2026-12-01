// Mod provider registry: the single source of truth for which content
// sources (Modrinth today; CurseForge and friends next) Beacon can search
// and install mods, plugins, shaders, and resource packs from — and the
// provider-agnostic types every mod-facing surface speaks.
//
// The shape mirrors `server-loader.ts`: adding a provider is a one-file
// change here (id + registry entry) plus a client implementing
// `ModProvider`. Everything downstream — search verbs, the web browser
// UI, the launcher's add-on picker, download-host trust gates — reads
// this registry instead of hardcoding "modrinth".
//
// Two invariants worth spelling out:
//
//   1. The normalized vocabulary is Modrinth-flavoured on purpose. Loader
//      facet strings ("fabric", "paper"), side classifications
//      ("required" | "optional" | "unsupported"), version channels
//      ("release" | "beta" | "alpha"), and sort keys are Beacon's
//      canonical vocabulary; every provider client translates its own
//      API's shapes INTO these. Consumers never branch on provider to
//      interpret a field.
//   2. Identity is (provider, projectId) / (provider, versionId). Bare
//      ids remain unique only within one provider, so every type that
//      leaves a provider client carries its `provider` discriminator and
//      persisted snapshots keep it.
//
// This module must stay free of `node:*`, zod, and drizzle: it is
// imported by `client-pack.ts` (browser bundles) and the launcher.

// `custom` is the operator's own library of jars (direct URLs, GitHub
// release assets — see custom-mods.ts). It speaks the same ModProvider
// contract so server-mod selections pin it like any registry, but it is
// server-only: its files live on hosts players' launchers don't trust, so
// player-facing surfaces filter to `PLAYER_MOD_PROVIDER_IDS`.
export const MOD_PROVIDER_IDS = ["modrinth", "curseforge", "custom"] as const;
export type ModProviderId = (typeof MOD_PROVIDER_IDS)[number];

// Providers whose files can ship to players (client packs, the launcher's
// add-on picker, the Atlas relay).
export const PLAYER_MOD_PROVIDER_IDS = ["modrinth", "curseforge"] as const;
export type PlayerModProviderId = (typeof PLAYER_MOD_PROVIDER_IDS)[number];

export function isPlayerModProviderId(
  value: string,
): value is PlayerModProviderId {
  return (PLAYER_MOD_PROVIDER_IDS as readonly string[]).includes(value);
}

// The provider assumed when a persisted row or wire payload predates the
// provider discriminator. Every parse boundary defaults to this, so
// legacy loadouts/snapshots keep resolving without a migration.
export const DEFAULT_MOD_PROVIDER = "modrinth" satisfies ModProviderId;

export function isModProviderId(value: string): value is ModProviderId {
  return (MOD_PROVIDER_IDS as readonly string[]).includes(value);
}

// Coerce an untrusted/legacy provider value to a known id. Unknown
// strings fall back to the default rather than throwing: a stale row
// written by a newer Beacon should degrade, not brick the loadout.
export function normalizeModProviderId(value: unknown): ModProviderId {
  return typeof value === "string" && isModProviderId(value)
    ? value
    : DEFAULT_MOD_PROVIDER;
}

// The project types Beacon knows how to search for. Matches Modrinth's
// `project_type` vocabulary (the canonical one — see invariant 1);
// provider clients map their own taxonomy into it. `projectType` on a
// summary stays a plain string so an unknown upstream type degrades to
// display-only instead of failing a parse.
export const PROJECT_TYPES = [
  "mod",
  "plugin",
  "resourcepack",
  "shader",
  "datapack",
  "modpack",
] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];

// ---- Normalized content types ----
//
// These moved here (renamed) from modrinth-client.ts when the multi-
// provider seam landed; `modrinth-client.ts` re-exports the old
// `Modrinth*` names as aliases. Field semantics are unchanged.

// Whether a project runs on / is needed by a given side. Modrinth's
// enum, adopted as the normalized one; providers without side metadata
// report "unknown".
export type ProjectSide = "required" | "optional" | "unsupported" | "unknown";

// A single gallery screenshot for a project. Search hits only carry raw
// URLs (no captions), so `title`/`description` are null there; a full
// project response carries captioned, ordered images.
export type ProjectGalleryImage = {
  url: string;
  featured: boolean;
  title: string | null;
  description: string | null;
};

export type ProjectLicense = {
  id: string;
  name: string;
  url: string | null;
};

export type ProviderProjectSummary = {
  // Which registry entry this came from. Part of the project's identity:
  // `projectId` is only unique within one provider.
  provider: ModProviderId;
  // Provider-internal id, stable across slug changes.
  projectId: string;
  // URL-safe slug; what users type.
  slug: string;
  title: string;
  description: string;
  // Markdown body for the project page; absent on search results.
  bodyMarkdown: string | null;
  // "plugin" for Paper/Bukkit/etc., "mod" for Fabric/Forge/etc. Kept as
  // a string (see PROJECT_TYPES) so an unknown upstream type degrades.
  projectType: string;
  loaders: string[];
  gameVersions: string[];
  categories: string[];
  iconUrl: string | null;
  // A representative screenshot for cards/hero.
  featuredImage: string | null;
  // Full gallery; populated on project detail, best-effort on search.
  gallery: ProjectGalleryImage[];
  // Project author/owner username; null when the source doesn't carry a
  // single owner.
  author: string | null;
  // SPDX-ish license descriptor; populated on project detail only.
  license: ProjectLicense | null;
  serverSide: ProjectSide;
  clientSide: ProjectSide;
  downloads: number;
  followers: number;
  latestVersionId: string | null;
  updatedAt: string;
};

export type ProviderVersionFile = {
  hashSha1: string;
  hashSha512: string;
  url: string;
  filename: string;
  primary: boolean;
  sizeBytes: number;
};

export type ProviderDependencyRef = {
  projectId: string | null;
  versionId: string | null;
  dependencyType: "required" | "optional" | "incompatible" | "embedded";
};

export type ProviderVersion = {
  provider: ModProviderId;
  versionId: string;
  projectId: string;
  name: string;
  versionNumber: string;
  versionType: "release" | "beta" | "alpha";
  loaders: string[];
  gameVersions: string[];
  changelog: string | null;
  files: ProviderVersionFile[];
  // Dependencies as raw project-id refs; resolving names is up to callers.
  dependencies: ProviderDependencyRef[];
  publishedAt: string;
  downloads: number;
};

export type ProviderSearchSort =
  | "relevance"
  | "downloads"
  | "follows"
  | "newest"
  | "updated";

export type ProviderSearchInput = {
  query: string;
  // Filters are AND-of-OR sets: `loaders` ORs the facet strings a hit may
  // match; `gameVersions` ORs the MC versions you'll accept.
  loaders?: readonly string[];
  gameVersions?: readonly string[];
  // Restrict to project types (see PROJECT_TYPES). Provider clients keep
  // their historical default when omitted.
  projectTypes?: readonly string[];
  // Only show projects that work on a server / on the client.
  serverSide?: readonly ProjectSide[];
  clientSide?: readonly ProjectSide[];
  // Result ordering in the normalized vocabulary; each client maps it to
  // its API's parameter. Omit for the provider default ("relevance").
  sort?: ProviderSearchSort;
  // Extra category facets (normalized slugs — see the registry's
  // `categories`). ANDs with the loader facet.
  categories?: readonly string[];
  limit?: number;
  offset?: number;
};

export type ProviderSearchResult = {
  hits: ProviderProjectSummary[];
  total: number;
  limit: number;
  offset: number;
};

// ---- Errors ----
//
// Provider clients throw these (or subclasses — `ModrinthError` extends
// `ModProviderError`) so cross-provider callers can switch on `name`
// without knowing which client produced the failure.

export class ModProviderError extends Error {
  public readonly detail?: { status?: number; body?: string };
  constructor(message: string, detail?: { status?: number; body?: string }) {
    super(message);
    this.name = "ModProviderError";
    this.detail = detail;
  }
}
export class ModProviderRateLimitedError extends ModProviderError {
  constructor(message: string, public readonly retryAfterMs: number) {
    super(message);
    this.name = "ModProviderRateLimitedError";
  }
}
export class ModProviderNotFoundError extends ModProviderError {
  constructor(public readonly resource: string) {
    super(`provider resource not found: ${resource}`);
    this.name = "ModProviderNotFoundError";
  }
}

// ---- HTTP adapter ----
//
// The minimal fetch shape a provider client needs, so hosts choose the
// transport: admin-rpc uses global fetch, the launcher adapts Tauri's
// http plugin (CORS-exempt) behind the same signature.

export type ModProviderFetchInit = {
  method: "GET" | "POST";
  headers: Record<string, string>;
  signal: AbortSignal;
  // JSON-encoded request body; present only on POST (CurseForge's bulk
  // file lookup is a POST endpoint).
  body?: string;
};

export type ModProviderFetchResponse = {
  status: number;
  // Lower-cased header map for case-insensitive lookup.
  headers: Record<string, string>;
  text: () => Promise<string>;
};

export type ModProviderFetcher = (
  url: string,
  init: ModProviderFetchInit,
) => Promise<ModProviderFetchResponse>;

// ---- The provider client contract ----
//
// One instance per provider per process (admin-rpc owns the singletons:
// one cache, one User-Agent, one rate-limit clock). Implementations are
// expected to be rate-limit aware and to single-flight + TTL-cache
// identical requests — see modrinth-client.ts for the reference shape.

export interface ModProvider {
  readonly id: ModProviderId;

  searchProjects(input: ProviderSearchInput): Promise<ProviderSearchResult>;

  getProject(idOrSlug: string): Promise<ProviderProjectSummary>;

  listVersions(
    idOrSlug: string,
    filter?: { loaders?: readonly string[]; gameVersions?: readonly string[] },
  ): Promise<ProviderVersion[]>;

  getVersion(versionId: string): Promise<ProviderVersion>;

  // Resolve a batch of project ids/slugs in one cached fan-out. Missing
  // projects map to null; other failures reject.
  resolveProjects(
    idsOrSlugs: readonly string[],
  ): Promise<Map<string, ProviderProjectSummary | null>>;

  // Cache control surface for tests and manual cache busting.
  invalidate(path?: string): void;
}

// ---- Registry ----

export type ModProviderCategory = { slug: string; label: string };

export type ModProviderInfo = {
  id: ModProviderId;
  // Human-facing name for badges and pickers.
  label: string;
  // Public project page for external "View on …" links.
  projectUrl: (project: { slug: string; projectType: string }) => string;
  // Public page for one version of a project (release notes / changelog).
  projectVersionUrl: (ref: { slug: string; versionId: string }) => string;
  // Hosts a version file's downloadUrl may point at. Feeds the pack
  // trust gate (`client-pack.ts`) and the launcher's download allowlist;
  // a provider whose CDN isn't listed here can't ship files to players.
  downloadHosts: readonly string[];
  // Curated category facets for the browse UI's chip row, in the
  // provider's own taxonomy (slugs must match what its search accepts).
  categories: readonly ModProviderCategory[];
  // The normalized sort orders this provider's search can express; the
  // browse UI hides the rest (CurseForge has no "follows" equivalent).
  sorts: readonly ProviderSearchSort[];
  // False for sources whose files players can't install (see
  // PLAYER_MOD_PROVIDER_IDS).
  playerInstallable: boolean;
  // A small, local catalog the browser lists in full before any query is
  // typed (the custom library). Registries need a query.
  listsWithoutQuery: boolean;
};

const MODRINTH_PROJECT_TYPE_PATHS: Record<string, string> = {
  mod: "mod",
  plugin: "plugin",
  resourcepack: "resourcepack",
  shader: "shader",
  datapack: "datapack",
  modpack: "modpack",
};

const CURSEFORGE_PROJECT_TYPE_PATHS: Record<string, string> = {
  mod: "mc-mods",
  plugin: "bukkit-plugins",
  resourcepack: "texture-packs",
  shader: "shaders",
  datapack: "data-packs",
  modpack: "modpacks",
};

export const MOD_PROVIDERS: readonly ModProviderInfo[] = [
  {
    id: "modrinth",
    label: "Modrinth",
    projectUrl: ({ slug, projectType }) => {
      const path = MODRINTH_PROJECT_TYPE_PATHS[projectType] ?? "project";
      return `https://modrinth.com/${path}/${encodeURIComponent(slug)}`;
    },
    projectVersionUrl: ({ slug, versionId }) =>
      `https://modrinth.com/project/${encodeURIComponent(slug)}/version/${encodeURIComponent(versionId)}`,
    downloadHosts: ["cdn.modrinth.com"],
    categories: [
      { slug: "utility", label: "Utility" },
      { slug: "optimization", label: "Optimization" },
      { slug: "management", label: "Management" },
      { slug: "game-mechanics", label: "Game mechanics" },
      { slug: "world-generation", label: "World gen" },
      { slug: "adventure", label: "Adventure" },
      { slug: "magic", label: "Magic" },
      { slug: "economy", label: "Economy" },
      { slug: "equipment", label: "Equipment" },
      { slug: "storage", label: "Storage" },
      { slug: "mobs", label: "Mobs" },
      { slug: "decoration", label: "Decoration" },
      { slug: "library", label: "Library" },
    ],
    sorts: ["relevance", "downloads", "follows", "newest", "updated"],
    playerInstallable: true,
    listsWithoutQuery: false,
  },
  {
    id: "curseforge",
    label: "CurseForge",
    projectUrl: ({ slug, projectType }) => {
      const path = CURSEFORGE_PROJECT_TYPE_PATHS[projectType] ?? "mc-mods";
      return `https://www.curseforge.com/minecraft/${path}/${encodeURIComponent(slug)}`;
    },
    // CurseForge has no stable per-file public URL without the numeric
    // file id path segment; the files tab is the closest durable link.
    projectVersionUrl: ({ slug, versionId }) =>
      `https://www.curseforge.com/minecraft/mc-mods/${encodeURIComponent(slug)}/files/${encodeURIComponent(versionId)}`,
    // Files download from edge.forgecdn.net / mediafilez.forgecdn.net;
    // the suffix match in `isAllowedDownloadHost` covers both.
    downloadHosts: ["forgecdn.net"],
    // CurseForge category slugs for the mc-mods class. The client
    // resolves slugs to numeric category ids at request time (the API
    // filters by id), so an outdated slug degrades to "no filter", not
    // an error.
    categories: [
      { slug: "server-utility", label: "Server utility" },
      { slug: "technology", label: "Technology" },
      { slug: "magic", label: "Magic" },
      { slug: "adventure-rpg", label: "Adventure & RPG" },
      { slug: "world-gen", label: "World gen" },
      { slug: "storage", label: "Storage" },
      { slug: "map-information", label: "Map & info" },
      { slug: "food", label: "Food" },
      { slug: "redstone", label: "Redstone" },
      { slug: "armor-weapons-tools", label: "Equipment" },
      { slug: "cosmetic", label: "Cosmetic" },
      { slug: "library-api", label: "Library" },
    ],
    sorts: ["relevance", "downloads", "newest", "updated"],
    playerInstallable: true,
    listsWithoutQuery: false,
  },
  {
    id: "custom",
    label: "Custom",
    // Custom sources have no public project page; link back to the library.
    projectUrl: ({ slug }) =>
      `/admin/server/mods?custom=${encodeURIComponent(slug)}`,
    projectVersionUrl: ({ slug }) =>
      `/admin/server/mods?custom=${encodeURIComponent(slug)}`,
    // Deliberately empty: nothing from a custom source may enter a player
    // pack (the pack trust gate rejects any host not listed here).
    downloadHosts: [],
    categories: [],
    sorts: ["relevance", "updated"],
    playerInstallable: false,
    listsWithoutQuery: true,
  },
] as const;

const BY_ID = new Map<string, ModProviderInfo>(
  MOD_PROVIDERS.map((p) => [p.id, p]),
);

export function getModProviderInfo(id: ModProviderId): ModProviderInfo {
  // The map is built from MOD_PROVIDER_IDS-typed entries, so a typed id
  // always resolves.
  return BY_ID.get(id)!;
}

export function modProviderLabel(id: ModProviderId): string {
  return getModProviderInfo(id).label;
}

// The public project page for a summary, using its own provider's URL
// scheme. The one place external link templates live.
export function providerProjectUrl(
  project: Pick<ProviderProjectSummary, "provider" | "slug" | "projectType">,
): string {
  return getModProviderInfo(project.provider).projectUrl(project);
}

export function providerProjectVersionUrl(
  provider: ModProviderId,
  ref: { slug: string; versionId: string },
): string {
  return getModProviderInfo(provider).projectVersionUrl(ref);
}

// Every host any registered provider may serve version files from.
// `client-pack.ts` folds these into the pack trust gate.
export const MOD_PROVIDER_DOWNLOAD_HOSTS: readonly string[] = [
  ...new Set(MOD_PROVIDERS.flatMap((p) => [...p.downloadHosts])),
];

// ---- Wire normalizers ----
//
// Flatten the typed shapes into the plain JSON the RPC contract returns.
// The admin-rpc verb handlers consume these so the wire response stays
// in sync with the typed surface used elsewhere in the codebase.

export function toWireProject(project: ProviderProjectSummary) {
  return {
    provider: project.provider,
    projectId: project.projectId,
    slug: project.slug,
    title: project.title,
    description: project.description,
    bodyMarkdown: project.bodyMarkdown,
    projectType: project.projectType,
    loaders: project.loaders,
    gameVersions: project.gameVersions,
    categories: project.categories,
    iconUrl: project.iconUrl,
    featuredImage: project.featuredImage,
    gallery: project.gallery,
    author: project.author,
    license: project.license,
    serverSide: project.serverSide,
    clientSide: project.clientSide,
    downloads: project.downloads,
    followers: project.followers,
    latestVersionId: project.latestVersionId,
    updatedAt: project.updatedAt,
  };
}

export function toWireVersion(version: ProviderVersion) {
  return {
    provider: version.provider,
    versionId: version.versionId,
    projectId: version.projectId,
    name: version.name,
    versionNumber: version.versionNumber,
    versionType: version.versionType,
    loaders: version.loaders,
    gameVersions: version.gameVersions,
    changelog: version.changelog,
    files: version.files,
    dependencies: version.dependencies,
    publishedAt: version.publishedAt,
    downloads: version.downloads,
  };
}

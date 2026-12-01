// Custom server mods: jars that don't live on a registry Beacon can search
// (Modrinth / CurseForge) — a direct download URL, or a release asset on a
// GitHub repository, public or private.
//
// Mental model: the operator registers a *source* once. Beacon fetches it
// (admin-rpc, with the source's credential when it has one), verifies the
// file is a real jar, hashes it, and records the result as a *version* of
// that source. A loadout then pins one version exactly like a Modrinth mod:
// the selection token is `custom:<sourceId>:<versionId>`, so catalog,
// validation, diffing, history and the updates panel all reuse the
// provider machinery (`provider: "custom"` in mod-provider.ts).
//
// Two properties are load-bearing:
//
//   1. Content addressing. A version is its SHA-256. At recreate admin-rpc
//      re-materializes the pinned jar from its cache (re-downloading if the
//      cache was lost) and refuses to boot a file whose hash moved — a
//      source URL that starts serving different bytes never silently
//      changes what the server runs. New bytes only arrive through an
//      explicit "check for updates", which records a new version.
//   2. Credentials never leave admin-rpc. Tokens are stored server-side and
//      cross the RPC boundary only as `RedactedCustomModCredential`
//      (presence boolean). A credential is bound to one host and is only
//      ever sent to that host — never forwarded across a redirect to a
//      different origin (GitHub asset downloads redirect to a signed CDN
//      URL that must not see the token).
//
// This module is pure (zod only — no node:*, no drizzle) so web client
// components can share the types and the `toProvider*` adapters. Storage
// lives in `custom-mods-service.ts`; fetching in admin-rpc.

import { z } from "zod";

import type {
  ProviderProjectSummary,
  ProviderVersion,
} from "./mod-provider.js";

// ---- Sources ----

// `owner/name`, GitHub's own character set.
export const GITHUB_REPO_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

// Release asset name glob: `*` is the only wildcard. Kept to filename-safe
// characters so it can't smuggle path or regex syntax.
export const ASSET_PATTERN_REGEX = /^[A-Za-z0-9._+*-]{1,120}$/;

const httpsUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      // https only: a plain-http jar is a code-execution MITM. No embedded
      // credentials: secrets belong in a stored credential, where they're
      // redacted and host-bound, not in a URL that ends up in logs.
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  }, "Must be an https:// URL without embedded credentials");

// ---- Source kinds ----
//
// Adding a source kind (GitLab, Gitea, a Maven repo, …) is three steps:
//
//   1. A spec schema here, added to `customModSpecSchema`. Kinds that host
//      releases build theirs with `releaseSourceSpec`, which supplies the
//      shared repo / asset pattern / pre-release fields.
//   2. Its entry in `CUSTOM_MOD_SOURCE_KINDS` (label, auth host, copy) —
//      the typed map refuses to compile until it exists.
//   3. Its driver in admin-rpc's custom-mod-sources.ts (`SOURCE_DRIVERS`),
//      which only has to turn the spec into a download; release kinds just
//      list and normalize releases and reuse the shared asset picker.
//
// Everything else — fetching, hashing, pinning, credentials, the recreate
// pass, the web form — is kind-agnostic and reads from these two tables.

// Fields every release-hosting kind shares. `repo` is the kind's own
// repository-path schema (GitHub is owner/name; GitLab allows subgroups).
export function releaseSourceSpec<K extends string>(
  kind: K,
  repo: z.ZodString,
) {
  return z.object({
    kind: z.literal(kind),
    repo,
    // Which release asset to install. `*.jar` (the default) works for repos
    // that publish one jar; Beacon ignores -sources/-javadoc/-dev jars.
    assetPattern: z
      .string()
      .trim()
      .regex(ASSET_PATTERN_REGEX, "Use a file name, with * as a wildcard")
      .default("*.jar"),
    // Whether "check for updates" may move to a pre-release.
    includePrereleases: z.boolean().default(false),
  });
}

const urlSpecSchema = z.object({
  kind: z.literal("url"),
  url: httpsUrlSchema,
});

const githubReleaseSpecSchema = releaseSourceSpec(
  "github-release",
  z.string().trim().regex(GITHUB_REPO_REGEX, "Use owner/repository"),
);

export const customModSpecSchema = z.discriminatedUnion("kind", [
  urlSpecSchema,
  githubReleaseSpecSchema,
]);
export type CustomModSpec = z.infer<typeof customModSpecSchema>;
export type CustomModSourceKind = CustomModSpec["kind"];
export type CustomModSpecOf<K extends CustomModSourceKind> = Extract<
  CustomModSpec,
  { kind: K }
>;
// The shape every release-hosting kind's spec has.
export type ReleaseSourceSpec = z.infer<ReturnType<typeof releaseSourceSpec<string>>>;

// What Beacon could read from inside the jar. Every field is best-effort:
// a jar without loader metadata still installs, it just can't be checked
// against the server's loader.
export const customModJarMetadataSchema = z.object({
  // fabric.mod.json `id`, mods.toml `modId`, plugin.yml `name`.
  modId: z.string().max(200).nullable(),
  name: z.string().max(200).nullable(),
  version: z.string().max(200).nullable(),
  description: z.string().max(2000).nullable(),
  // Normalized loader facets (server-loader vocabulary). Empty = unknown.
  loaders: z.array(z.string().max(40)).max(10),
  // "mod" or "plugin", from which descriptor the jar carries.
  projectType: z.enum(["mod", "plugin"]).nullable(),
  // The declared Minecraft requirement verbatim (a range like ">=1.21"),
  // display-only: ranges aren't the discrete version lists the
  // compatibility check compares.
  minecraftRequirement: z.string().max(200).nullable(),
});
export type CustomModJarMetadata = z.infer<typeof customModJarMetadataSchema>;

export const customModVersionSchema = z.object({
  // First 16 hex chars of the SHA-256: unique per content within a source,
  // and safe in a selection token.
  versionId: z.string().regex(/^[a-f0-9]{16}$/),
  // Human label: the release tag, the jar's own version, or the fetch date.
  label: z.string().max(200),
  filename: z.string().max(255),
  sizeBytes: z.number().int().nonnegative(),
  sha1: z.string().regex(/^[a-f0-9]{40}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sha512: z.string().regex(/^[a-f0-9]{128}$/),
  // Where the bytes came from (the asset API URL for GitHub). Never carries
  // a credential; may be re-fetched at recreate if the cache is gone.
  downloadUrl: z.string().max(2000),
  prerelease: z.boolean().default(false),
  // Upstream publish time (release date) when known, else fetch time. The
  // updates panel orders by this, like provider versions.
  publishedAt: z.string(),
  fetchedAt: z.string(),
  changelog: z.string().max(20_000).nullable().default(null),
  metadata: customModJarMetadataSchema,
});
export type CustomModVersion = z.infer<typeof customModVersionSchema>;

// The id doubles as the selection token's slug, so it stays within the
// token alphabet (see server-mods-service ENTRY_REGEX) and lower-case.
export const CUSTOM_MOD_SOURCE_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const customModSourceSchema = z.object({
  id: z.string().regex(CUSTOM_MOD_SOURCE_ID_REGEX),
  name: z.string().trim().min(1).max(80),
  spec: customModSpecSchema,
  credentialId: z.string().nullable().default(null),
  // Newest first. Capped (see MAX_CUSTOM_MOD_VERSIONS) so a long-lived
  // source doesn't grow the settings row without bound; a version that's
  // still pinned by a loadout is never pruned.
  versions: z.array(customModVersionSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomModSource = z.infer<typeof customModSourceSchema>;

export const MAX_CUSTOM_MOD_VERSIONS = 10;
export const MAX_CUSTOM_MOD_SOURCES = 100;
// Largest jar Beacon will download. Real server mods are a few MB; the cap
// is a guard against a URL that streams forever, not a policy.
export const MAX_CUSTOM_MOD_BYTES = 256 * 1024 * 1024;

// ---- Credentials ----

export const HOSTNAME_REGEX =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

// The host GitHub release lookups and downloads authenticate against.
export const GITHUB_API_HOST = "api.github.com";

export const customModCredentialSchema = z.object({
  id: z.string().min(1),
  label: z.string().trim().min(1).max(80),
  // The only host this token is ever sent to (exact match, lower-case).
  host: z.string().regex(HOSTNAME_REGEX),
  // Sent as `Authorization: Bearer <token>` (GitHub fine-grained/classic
  // PATs, GitLab PATs, most artifact hosts).
  token: z.string().min(1),
  createdAt: z.string(),
});
export type CustomModCredential = z.infer<typeof customModCredentialSchema>;

export const redactedCustomModCredentialSchema = z.object({
  id: z.string(),
  label: z.string(),
  host: z.string(),
  hasToken: z.boolean(),
  createdAt: z.string(),
});
export type RedactedCustomModCredential = z.infer<
  typeof redactedCustomModCredentialSchema
>;

export function redactCustomModCredential(
  credential: CustomModCredential,
): RedactedCustomModCredential {
  return {
    id: credential.id,
    label: credential.label,
    host: credential.host,
    hasToken: credential.token.length > 0,
    createdAt: credential.createdAt,
  };
}

// Save input: absent id ⇒ create; empty token on edit ⇒ keep the stored one.
export const saveCustomModCredentialInputSchema = z.object({
  id: z.string().max(80).optional(),
  label: z.string().trim().min(1).max(80),
  host: z
    .string()
    .trim()
    .toLowerCase()
    .regex(HOSTNAME_REGEX, "Use a bare host name, like api.github.com"),
  token: z.string().max(4000).default(""),
});
export type SaveCustomModCredentialInput = z.infer<
  typeof saveCustomModCredentialInputSchema
>;

export type CustomModSourceKindInfo<S extends CustomModSpec> = {
  kind: S["kind"];
  // Picker label.
  label: string;
  // "release": a repository's releases (repo + asset pattern + pre-release
  // fields, see `releaseSourceSpec`). "url": one fixed download link.
  family: "release" | "url";
  // The host requests authenticate against: what a credential must be
  // bound to.
  authHost(spec: S): string;
  // The fixed auth host, when the kind has one (prefills token forms).
  staticAuthHost: string | null;
  // One-line origin for list rows, and the owner shown as the author.
  describe(spec: S): string;
  owner(spec: S): string | null;
  // A display name when the jar doesn't carry one.
  defaultName(spec: S): string | null;
  // Form copy for the repo field (release family only).
  repoField?: { label: string; placeholder: string; hint: string };
  // What kind of token to create, shown next to the token field.
  tokenHint: string;
};

type KindTable = {
  [K in CustomModSourceKind]: CustomModSourceKindInfo<CustomModSpecOf<K>>;
};

function urlPath(spec: { url: string }): URL {
  return new URL(spec.url);
}

export const CUSTOM_MOD_SOURCE_KINDS: KindTable = {
  "github-release": {
    kind: "github-release",
    label: "GitHub release",
    family: "release",
    authHost: () => GITHUB_API_HOST,
    staticAuthHost: GITHUB_API_HOST,
    describe: (spec) => `GitHub releases · ${spec.repo} · ${spec.assetPattern}`,
    owner: (spec) => spec.repo.split("/")[0] ?? null,
    defaultName: (spec) => spec.repo.split("/")[1] ?? null,
    repoField: {
      label: "Repository",
      placeholder: "my-org/my-mod",
      hint: "owner/name on GitHub.",
    },
    tokenHint:
      "A fine-grained token with read-only Contents access to the repo.",
  },
  url: {
    kind: "url",
    label: "Download URL",
    family: "url",
    authHost: (spec) => urlPath(spec).hostname.toLowerCase(),
    staticAuthHost: null,
    describe: (spec) => `${urlPath(spec).hostname}${urlPath(spec).pathname}`,
    owner: () => null,
    defaultName: () => null,
    tokenHint: "Sent as a Bearer token.",
  },
};

// Registry order, for pickers.
export const CUSTOM_MOD_SOURCE_KIND_LIST: readonly CustomModSourceKindInfo<CustomModSpec>[] =
  Object.values(CUSTOM_MOD_SOURCE_KINDS) as CustomModSourceKindInfo<CustomModSpec>[];

// The kind entry for a spec. The cast is the one place TypeScript can't see
// that `spec.kind` and the table key agree.
export function customModSourceKind<S extends CustomModSpec>(
  spec: S,
): CustomModSourceKindInfo<S> {
  return CUSTOM_MOD_SOURCE_KINDS[spec.kind] as unknown as CustomModSourceKindInfo<S>;
}

export function customModAuthHost(spec: CustomModSpec): string {
  return customModSourceKind(spec).authHost(spec);
}

// ---- Helpers ----

// A slug-ish id from a display name plus a random suffix, so two sources
// with the same name never collide. `random` is injected (hex string) to
// keep this module free of node:crypto.
export function customModSourceId(name: string, random: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const suffix = random.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6);
  return base ? `${base}-${suffix}` : `mod-${suffix}`;
}

export function customModVersionId(sha256: string): string {
  return sha256.slice(0, 16);
}

// Glob match for release asset names: `*` matches any run of characters,
// case-insensitive (GitHub asset names are case-preserving).
export function matchesAssetPattern(name: string, pattern: string): boolean {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\-]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`, "i").test(name);
}

// Jars a build commonly publishes next to the real one. Skipped when a
// pattern matches more than one asset so `*.jar` keeps working.
const AUXILIARY_JAR = /-(sources|javadoc|dev|api|slim)\.jar$/i;

// Picks the one asset a pattern means, or explains why it can't.
export function selectReleaseAsset<T extends { name: string }>(
  assets: readonly T[],
  pattern: string,
): { asset: T } | { error: string } {
  const matches = assets.filter((a) => matchesAssetPattern(a.name, pattern));
  if (matches.length === 0) {
    return { error: `no release asset matches "${pattern}"` };
  }
  if (matches.length === 1) return { asset: matches[0]! };
  const primary = matches.filter((a) => !AUXILIARY_JAR.test(a.name));
  if (primary.length === 1) return { asset: primary[0]! };
  return {
    error:
      `"${pattern}" matches ${matches.length} assets (${matches
        .slice(0, 4)
        .map((a) => a.name)
        .join(", ")}); use a narrower asset pattern`,
  };
}

// Human description of where a source comes from, for list rows.
export function describeCustomModSpec(spec: CustomModSpec): string {
  return customModSourceKind(spec).describe(spec);
}

// Keep the newest `MAX_CUSTOM_MOD_VERSIONS`, plus anything still pinned.
export function pruneCustomModVersions(
  versions: readonly CustomModVersion[],
  pinnedVersionIds: ReadonlySet<string>,
): CustomModVersion[] {
  return versions.filter(
    (v, index) =>
      index < MAX_CUSTOM_MOD_VERSIONS || pinnedVersionIds.has(v.versionId),
  );
}

// ---- Provider adapters ----
//
// A source is a project and each fetched file a version, so the generic
// server-mod pipeline (catalog, validation, updates) treats custom mods
// like any other provider's.

export function customModToProviderProject(
  source: CustomModSource,
): ProviderProjectSummary {
  const latest = source.versions[0] ?? null;
  const meta = latest?.metadata;
  return {
    provider: "custom",
    projectId: source.id,
    slug: source.id,
    title: source.name,
    description: meta?.description ?? describeCustomModSpec(source.spec),
    bodyMarkdown: null,
    projectType: meta?.projectType ?? "mod",
    loaders: meta?.loaders ?? [],
    // Jars declare ranges, not lists; leave empty so the version check
    // doesn't flag every custom mod (the requirement is shown instead).
    gameVersions: [],
    categories: [],
    iconUrl: null,
    featuredImage: null,
    gallery: [],
    author: customModSourceKind(source.spec).owner(source.spec),
    license: null,
    // The operator added it to run on the server.
    serverSide: "required",
    clientSide: "unknown",
    downloads: 0,
    followers: 0,
    latestVersionId: latest?.versionId ?? null,
    updatedAt: source.updatedAt,
  };
}

export function customModToProviderVersion(
  source: CustomModSource,
  version: CustomModVersion,
): ProviderVersion {
  return {
    provider: "custom",
    versionId: version.versionId,
    projectId: source.id,
    name: version.label,
    versionNumber: version.metadata.version ?? version.label,
    versionType: version.prerelease ? "beta" : "release",
    loaders: version.metadata.loaders,
    gameVersions: [],
    changelog: version.changelog,
    files: [
      {
        hashSha1: version.sha1,
        hashSha512: version.sha512,
        url: version.downloadUrl,
        filename: version.filename,
        primary: true,
        sizeBytes: version.sizeBytes,
      },
    ],
    dependencies: [],
    publishedAt: version.publishedAt,
    downloads: 0,
  };
}

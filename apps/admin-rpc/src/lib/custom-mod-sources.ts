// Resolves a custom mod source to its newest file and fetches it into a
// verified, hashed `CustomModVersion` (see custom-mods.ts). Used when a
// source is added and when the operator checks it for updates; boot-time
// re-materialization of an already-pinned version lives in
// custom-mods-container-env.ts.

import {
  GITHUB_API_HOST,
  customModAuthHost,
  customModVersionId,
  selectReleaseAsset,
  type CustomModCredential,
  type CustomModSourceKind,
  type CustomModSpec,
  type CustomModSpecOf,
  type CustomModVersion,
  type ReleaseSourceSpec,
} from "@beacon/shared/custom-mods";

import {
  CustomModFetchError,
  downloadJarToCache,
  httpErrorMessage,
  secureFetch,
  type CredentialBinding,
  type FetchLike,
} from "./custom-mod-fetch.js";

// The request a version's bytes come from.
export type ResolvedArtifact = {
  downloadUrl: string;
  accept?: string;
  filename?: string;
  label: string;
  prerelease: boolean;
  publishedAt: string | null;
  changelog: string | null;
};

// A credential only applies if it's bound to the host the source talks to.
// Checked at save time too; re-checked here so a credential edited to a
// different host can never be sent somewhere it wasn't meant for.
export function credentialBinding(
  spec: CustomModSpec,
  credential: CustomModCredential | null | undefined,
): CredentialBinding {
  if (!credential) return null;
  const host = customModAuthHost(spec);
  if (credential.host !== host) {
    throw new CustomModFetchError(
      `credential "${credential.label}" is for ${credential.host}, but this source needs ${host}`,
    );
  }
  return { host, token: credential.token };
}

// GET a JSON document through the credential-scoped fetcher.
export async function fetchJson(
  url: string,
  credential: CredentialBinding,
  accept: string,
  fetchImpl?: FetchLike,
): Promise<unknown> {
  const { response, finalUrl } = await secureFetch(url, { credential, accept, fetchImpl });
  if (!response.ok) {
    await response.body?.cancel();
    throw new CustomModFetchError(
      httpErrorMessage(response.status, finalUrl, credential !== null),
      response.status,
    );
  }
  return response.json();
}

// ---- Drivers ----
//
// One per source kind (see CUSTOM_MOD_SOURCE_KINDS in @beacon/shared for
// the rest of the recipe). A driver only turns a spec into the newest
// download; fetching, hashing, pinning and credential scoping are shared.

export type SourceDriver<S extends CustomModSpec> = {
  resolveLatest(
    spec: S,
    credential: CredentialBinding,
    fetchImpl?: FetchLike,
  ): Promise<ResolvedArtifact>;
  // Accept header a download needs (GitHub's asset API answers JSON
  // without it). Also used when a pinned jar is re-fetched at recreate.
  downloadAccept?: string;
};

// A release in the shape every release-hosting kind maps its API into.
export type NormalizedRelease = {
  tag: string;
  draft: boolean;
  prerelease: boolean;
  publishedAt: string | null;
  body: string | null;
  assets: { name: string; downloadUrl: string }[];
};

// The shared half of every release kind: walk newest-first releases, skip
// drafts / unwanted pre-releases / releases without a matching asset, and
// pick the asset. A kind supplies only `listReleases`.
export function releaseDriver<S extends CustomModSpec & ReleaseSourceSpec>(opts: {
  listReleases(
    spec: S,
    credential: CredentialBinding,
    fetchImpl?: FetchLike,
  ): Promise<NormalizedRelease[]>;
  downloadAccept?: string;
}): SourceDriver<S> {
  return {
    downloadAccept: opts.downloadAccept,
    async resolveLatest(spec, credential, fetchImpl) {
      const releases = await opts.listReleases(spec, credential, fetchImpl);
      const errors: string[] = [];
      for (const release of releases) {
        if (release.draft) continue;
        if (release.prerelease && !spec.includePrereleases) continue;
        const picked = selectReleaseAsset(release.assets, spec.assetPattern);
        if ("error" in picked) {
          errors.push(`${release.tag}: ${picked.error}`);
          continue;
        }
        return {
          downloadUrl: picked.asset.downloadUrl,
          accept: opts.downloadAccept,
          filename: picked.asset.name,
          label: release.tag,
          prerelease: release.prerelease,
          publishedAt: release.publishedAt,
          changelog: release.body ? release.body.slice(0, 20_000) : null,
        };
      }
      if (releases.length === 0) {
        throw new CustomModFetchError(
          `${spec.repo} has no published releases${credential ? "" : " (if it's private, add a credential)"}`,
        );
      }
      throw new CustomModFetchError(
        `no usable release in ${spec.repo}${errors.length ? `: ${errors.slice(0, 2).join("; ")}` : ""}`,
      );
    },
  };
}

const urlDriver: SourceDriver<CustomModSpecOf<"url">> = {
  async resolveLatest(spec) {
    return {
      downloadUrl: spec.url,
      label: "",
      prerelease: false,
      publishedAt: null,
      changelog: null,
    };
  },
};

type GithubRelease = {
  tag_name: string;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  assets: { name: string; url: string }[];
};

function isGithubRelease(value: unknown): value is GithubRelease {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return typeof r.tag_name === "string" && Array.isArray(r.assets);
}

const githubReleaseDriver = releaseDriver<CustomModSpecOf<"github-release">>({
  // The asset API URL (not browser_download_url) works for private repos
  // with a token, and redirects to a signed CDN URL when asked for bytes.
  downloadAccept: "application/octet-stream",
  async listReleases(spec, credential, fetchImpl) {
    const json = await fetchJson(
      `https://${GITHUB_API_HOST}/repos/${spec.repo}/releases?per_page=30`,
      credential,
      "application/vnd.github+json",
      fetchImpl,
    );
    return (Array.isArray(json) ? json.filter(isGithubRelease) : []).map((r) => ({
      tag: r.tag_name,
      draft: r.draft,
      prerelease: r.prerelease,
      publishedAt: r.published_at,
      body: r.body,
      assets: r.assets.map((a) => ({ name: a.name, downloadUrl: a.url })),
    }));
  },
});

const SOURCE_DRIVERS: {
  [K in CustomModSourceKind]: SourceDriver<CustomModSpecOf<K>>;
} = {
  url: urlDriver,
  "github-release": githubReleaseDriver,
};

export function sourceDriver<S extends CustomModSpec>(spec: S): SourceDriver<S> {
  // Same table-key/kind agreement the shared registry relies on.
  return SOURCE_DRIVERS[spec.kind] as unknown as SourceDriver<S>;
}

export function resolveLatestArtifact(
  spec: CustomModSpec,
  credential: CredentialBinding,
  fetchImpl?: FetchLike,
): Promise<ResolvedArtifact> {
  return sourceDriver(spec).resolveLatest(spec, credential, fetchImpl);
}

// Fetches an artifact into the cache and describes it as a version.
export async function fetchArtifactVersion(
  artifact: ResolvedArtifact,
  credential: CredentialBinding,
  options: { now?: Date; cacheDir?: string; fetchImpl?: FetchLike } = {},
): Promise<CustomModVersion> {
  const now = (options.now ?? new Date()).toISOString();
  const jar = await downloadJarToCache(artifact.downloadUrl, {
    credential,
    accept: artifact.accept,
    preferredFilename: artifact.filename,
    cacheDir: options.cacheDir,
    fetchImpl: options.fetchImpl,
  });
  return {
    versionId: customModVersionId(jar.sha256),
    label: artifact.label || jar.metadata.version || now.slice(0, 10),
    filename: jar.filename,
    sizeBytes: jar.sizeBytes,
    sha1: jar.sha1,
    sha256: jar.sha256,
    sha512: jar.sha512,
    downloadUrl: artifact.downloadUrl,
    prerelease: artifact.prerelease,
    publishedAt: artifact.publishedAt ?? now,
    fetchedAt: now,
    changelog: artifact.changelog,
    metadata: jar.metadata,
  };
}

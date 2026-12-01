// Network + cache layer for custom server mods.
//
// Security properties this module owns (see custom-mods.ts for the model):
//
//   - https only, on every hop. A redirect to http:// is refused.
//   - A credential is attached only to requests whose host EXACTLY matches
//     the credential's bound host. Redirects are followed manually so the
//     Authorization header is never forwarded to another origin (GitHub's
//     asset API answers with a 302 to a pre-signed CDN URL).
//   - Tokens never appear in errors or logs: messages name the host and
//     path only — never the query string (signed URLs carry secrets there)
//     and never request headers.
//   - Downloads are size-capped, time-limited, hashed while streaming, and
//     land in the cache only after they're verified to be a jar.
//
// The cache is content-addressed under the Minecraft data dir —
// `<DATA_DIR>/.beacon/custom-mods/<sha256>/<filename>` — because that's
// the one volume both admin-rpc (/mc-data) and the game container (/data)
// mount: itzg installs the jar from the container-side path at boot.

import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  MAX_CUSTOM_MOD_BYTES,
  type CustomModJarMetadata,
} from "@beacon/shared/custom-mods";

import { inspectJar } from "./custom-mod-jar.js";

const USER_AGENT = "thoughts-on-things/beacon (admin-rpc; custom-mods)";
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

// Relative to the Minecraft data dir, identical on both sides of the mount.
export const CUSTOM_MODS_CACHE_SUBDIR = ".beacon/custom-mods";
// Where the game container sees the data dir (compose: ./data:/data).
export const MINECRAFT_CONTAINER_DATA_DIR = "/data";

export function customModsCacheDir(dataDir = process.env.DATA_DIR ?? "/mc-data"): string {
  return join(dataDir, CUSTOM_MODS_CACHE_SUBDIR);
}

export type CredentialBinding = { host: string; token: string } | null;

export class CustomModFetchError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "CustomModFetchError";
  }
}

// host + path, no query/fragment: safe to show and log.
export function describeUrl(url: string | URL): string {
  try {
    const u = typeof url === "string" ? new URL(url) : url;
    return `${u.host}${u.pathname}`;
  } catch {
    return "(invalid url)";
  }
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type SecureFetchOptions = {
  credential: CredentialBinding;
  accept?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
};

// GET with manual, credential-scoped redirect handling. Returns the final
// non-redirect response (any status); callers decide what's an error.
export async function secureFetch(
  url: string,
  options: SecureFetchOptions,
): Promise<{ response: Response; finalUrl: URL }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = AbortSignal.any([
    AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
    ...(options.signal ? [options.signal] : []),
  ]);
  let current = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:") {
      throw new CustomModFetchError(
        `refusing non-https URL ${describeUrl(current)}`,
      );
    }
    const headers: Record<string, string> = {
      "user-agent": USER_AGENT,
      accept: options.accept ?? "*/*",
    };
    const credential = options.credential;
    if (credential && current.hostname.toLowerCase() === credential.host) {
      headers.authorization = `Bearer ${credential.token}`;
    }
    let response: Response;
    try {
      response = await fetchImpl(current.toString(), {
        method: "GET",
        headers,
        redirect: "manual",
        signal,
      });
    } catch (err) {
      const reason =
        err instanceof Error && err.name === "TimeoutError"
          ? "timed out"
          : "could not connect";
      throw new CustomModFetchError(`${reason} fetching ${describeUrl(current)}`);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) {
        throw new CustomModFetchError(
          `redirect without a location from ${describeUrl(current)}`,
        );
      }
      current = new URL(location, current);
      continue;
    }
    return { response, finalUrl: current };
  }
  throw new CustomModFetchError(`too many redirects fetching ${describeUrl(url)}`);
}

export function httpErrorMessage(status: number, url: string | URL, hasCredential: boolean): string {
  const where = describeUrl(url);
  if (status === 401 || status === 403) {
    return hasCredential
      ? `${where} rejected the credential (HTTP ${status}); check the token's access`
      : `${where} needs authentication (HTTP ${status}); add a credential for this host`;
  }
  if (status === 404) {
    return hasCredential
      ? `${where} was not found (HTTP 404); check the address and that the token can see it`
      : `${where} was not found (HTTP 404); if it's private, add a credential`;
  }
  return `${where} answered HTTP ${status}`;
}

// ---- Download into the content-addressed cache ----

export type DownloadedJar = {
  sha1: string;
  sha256: string;
  sha512: string;
  sizeBytes: number;
  filename: string;
  metadata: CustomModJarMetadata;
  // Absolute path inside admin-rpc's view of the data dir.
  path: string;
};

// Filenames end up in the server's mods dir: keep them to a boring alphabet
// and always `.jar`.
export function sanitizeJarFilename(raw: string | null | undefined): string {
  const base = (raw ?? "").split(/[\\/]/).pop() ?? "";
  let name = base.replace(/[^A-Za-z0-9._+-]/g, "_").replace(/^\.+/, "").slice(0, 120);
  if (!name) name = "mod";
  if (!name.toLowerCase().endsWith(".jar")) name = `${name}.jar`;
  return name;
}

function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1]!.trim().replace(/^"|"$/g, ""));
    } catch {
      // fall through to the plain form
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain ? plain[1]!.trim() : null;
}

export type DownloadOptions = {
  credential: CredentialBinding;
  accept?: string;
  // Name to install the jar under (e.g. the GitHub asset name). Falls back
  // to Content-Disposition, then the request URL's last path segment.
  preferredFilename?: string;
  // When set, the download must hash to this or it's discarded.
  expectedSha256?: string;
  cacheDir?: string;
  maxBytes?: number;
  fetchImpl?: FetchLike;
};

export async function downloadJarToCache(
  url: string,
  options: DownloadOptions,
): Promise<DownloadedJar> {
  const cacheDir = options.cacheDir ?? customModsCacheDir();
  const maxBytes = options.maxBytes ?? MAX_CUSTOM_MOD_BYTES;
  const { response, finalUrl } = await secureFetch(url, {
    credential: options.credential,
    accept: options.accept,
    timeoutMs: DOWNLOAD_TIMEOUT_MS,
    fetchImpl: options.fetchImpl,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new CustomModFetchError(
      httpErrorMessage(response.status, finalUrl, options.credential !== null),
      response.status,
    );
  }
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body.cancel();
    throw new CustomModFetchError(
      `${describeUrl(url)} is ${Math.round(declared / 1024 / 1024)} MB; the limit is ${Math.round(maxBytes / 1024 / 1024)} MB`,
    );
  }

  const filename = sanitizeJarFilename(
    options.preferredFilename ??
      filenameFromDisposition(response.headers.get("content-disposition")) ??
      new URL(url).pathname,
  );

  await mkdir(cacheDir, { recursive: true });
  const tmp = join(cacheDir, `.tmp-${randomUUID()}`);
  const sha1 = createHash("sha1");
  const sha256 = createHash("sha256");
  const sha512 = createHash("sha512");
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > maxBytes) {
        done(
          new CustomModFetchError(
            `${describeUrl(url)} exceeded the ${Math.round(maxBytes / 1024 / 1024)} MB limit`,
          ),
        );
        return;
      }
      sha1.update(chunk);
      sha256.update(chunk);
      sha512.update(chunk);
      done(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      meter,
      createWriteStream(tmp, { mode: 0o644 }),
    );
    const digest = sha256.digest("hex");
    if (options.expectedSha256 && digest !== options.expectedSha256) {
      throw new CustomModFetchError(
        `${describeUrl(url)} now serves different bytes than the pinned version ` +
          `(expected sha256 ${options.expectedSha256.slice(0, 12)}…, got ${digest.slice(0, 12)}…); ` +
          "check for updates to pin the new file deliberately",
      );
    }
    const metadata = await inspectJar(tmp);
    const dir = join(cacheDir, digest);
    await mkdir(dir, { recursive: true });
    const path = join(dir, filename);
    await rename(tmp, path);
    return {
      sha1: sha1.digest("hex"),
      sha256: digest,
      sha512: sha512.digest("hex"),
      sizeBytes: size,
      filename,
      metadata,
      path,
    };
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

// The cached jar for a pinned version, if present with the right size.
// (Content addressing makes the directory name the hash; a size check
// catches truncation without re-hashing hundreds of MB on every boot.)
export async function cachedJarPath(
  sha256: string,
  filename: string,
  sizeBytes: number,
  cacheDir = customModsCacheDir(),
): Promise<string | null> {
  const path = join(cacheDir, sha256, filename);
  try {
    const info = await stat(path);
    return info.isFile() && info.size === sizeBytes ? path : null;
  } catch {
    return null;
  }
}

// The game container's path for a cached jar.
export function containerJarPath(sha256: string, filename: string): string {
  return `${MINECRAFT_CONTAINER_DATA_DIR}/${CUSTOM_MODS_CACHE_SUBDIR}/${sha256}/${filename}`;
}

// Removes cached jars no version references any more.
export async function pruneCustomModsCache(
  keepSha256: ReadonlySet<string>,
  cacheDir = customModsCacheDir(),
): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(cacheDir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (/^[a-f0-9]{64}$/.test(name) && !keepSha256.has(name)) {
      await rm(join(cacheDir, name), { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

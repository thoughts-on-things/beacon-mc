/**
 * Typed client for the Atlas public directory API.
 *
 * The launcher reads the live globe from Atlas's read-only `GET /api/directory`
 * (the same feed the Atlas `/servers` page renders). The route carries no CORS
 * headers, so the transport differs by context:
 *
 *   - Browser / dev / preview: fetch the same-origin `/atlas-api` path, which
 *     Vite proxies to the Atlas origin (see vite.config.ts).
 *   - Packaged Tauri build: there is no proxy, and the webview enforces CORS,
 *     so fetch the absolute Atlas origin through the Tauri http plugin, which
 *     runs the request in Rust (scoped in capabilities/default.json) and so
 *     isn't subject to the webview's CORS.
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

import type { DirectoryResponse } from "@thoughts-on-things/beacon-protocol/directory";

import { isTauri } from "./tauri";

/** Production Atlas origin. Packaged launcher builds must work even when CI or
 *  a local packager forgets to inject `VITE_ATLAS_URL`. */
export const DEFAULT_ATLAS_PUBLIC_URL = "https://beacon-mc.io";
/** Path on the Atlas origin (`/api/directory`). */
const ATLAS_DIRECTORY_PATH = "/api/directory";
/** Same-origin Vite proxy path → `${VITE_ATLAS_URL}/api/directory` (dev only). */
const ATLAS_PROXY_PATH = `/atlas-api${ATLAS_DIRECTORY_PATH}`;

/** Absolute Atlas origin, for the native transport + building public links the
 *  API doesn't carry (the directory payload strips `publicUrl`). */
export const ATLAS_PUBLIC_URL =
  import.meta.env?.VITE_ATLAS_URL ?? DEFAULT_ATLAS_PUBLIC_URL;

/**
 * Atlas-hosted skin proxy for a player's raw 64×64 skin PNG (seed = MC uuid or
 * username). Reuses the SAME resolver + cache the web/atlas player faces use, so
 * the launcher's profile face matches the web. It's only an image `src` — image
 * loads aren't CORS-gated, so this needs no Vite proxy or http-plugin path.
 */
export function skinUrl(seed: string): string {
  return new URL(`/api/skin/${encodeURIComponent(seed)}`, ATLAS_PUBLIC_URL).toString();
}

/** The public `/b/<slug>` profile URL for a beacon, on the Atlas origin. */
export function beaconProfileUrl(slug: string): string {
  return new URL(`/b/${slug}`, ATLAS_PUBLIC_URL).toString();
}

/** A public page on the Atlas origin (e.g. `/terms`, `/privacy`). */
export function atlasPageUrl(path: string): string {
  return new URL(path, ATLAS_PUBLIC_URL).toString();
}

/**
 * Whether a URL's origin is one the launcher trusts as its Atlas broker.
 *
 * SECURITY: the launcher only ever sends its Microsoft access token to Atlas,
 * and a `beacon://play?host=<origin>` deep link is attacker-controllable — a
 * crafted beacon can return any `issuer` from `/auth/launcher/start`. So the
 * issuer is checked against this before the token leaves (see beacon-session.ts).
 * Trusted = the Atlas this build targets (`ATLAS_PUBLIC_URL`), plus loopback for
 * a local `just launcher-app` run (a remote attacker can't point an issuer at
 * the user's own machine, so the token can't be exfiltrated there).
 */
export function isTrustedAtlasOrigin(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.origin === new URL(ATLAS_PUBLIC_URL).origin) return true;
  const host = parsed.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

/**
 * Fetch the live directory. Throws on a non-2xx response or a transport
 * error; the caller (`useDirectory`) maps any throw to the empty offline state
 * (retryable). Kept a thin typed wrapper — no fallback logic here.
 */
export async function fetchDirectory(
  signal?: AbortSignal,
): Promise<DirectoryResponse> {
  const native = isTauri();
  // Native: absolute origin via the http plugin. Web/dev: the Vite proxy path.
  const url = native
    ? new URL(ATLAS_DIRECTORY_PATH, ATLAS_PUBLIC_URL).toString()
    : ATLAS_PROXY_PATH;
  const doFetch = native ? tauriFetch : fetch;

  const res = await doFetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Atlas directory responded ${res.status}`);
  }
  return (await res.json()) as DirectoryResponse;
}

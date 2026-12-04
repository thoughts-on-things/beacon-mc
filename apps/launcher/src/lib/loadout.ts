/**
 * Resolve a loadout's client pack from the beacon that owns it.
 *
 * A `beacon://play/<id>?host=<origin>` deep link carries the beacon's own web
 * app origin (see `@thoughts-on-things/beacon-protocol/play`); the launcher fetches the loadout
 * manifest from there — NOT from Atlas, which is directory-only. The manifest
 * is the same `ClientPack` the beacon builds its `.mrpack` from — or a
 * `vanilla` manifest when the loadout has nothing to install client-side —
 * served as JSON at `/i/<id>/manifest.json` (apps/web).
 *
 * Transport mirrors `atlas.ts`: the packaged webview enforces CORS and has no
 * Vite proxy, so a native build fetches through the Tauri http plugin (runs in
 * Rust, scoped in capabilities/default.json); the browser/dev build uses
 * `fetch`. The manifest is validated with the SAME trust gate the launch engine
 * applies, so an untrusted or malformed manifest is rejected here, before
 * anything is shown as installable.
 *
 * Member-only manifests are authorized by the launcher's Beacon session (see
 * `beacon-session.ts`), presented as `Authorization: Bearer`. A public/shared
 * loadout needs none, so the fetch tries unauthenticated first and only links a
 * session when the beacon answers 401/403 — then retries once.
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

import {
  formatServerAddress,
  isLaunchLoader,
  parseClientMods,
  parseServerAddress,
  validateLaunchManifest,
  type LaunchManifest,
} from "@beacon/shared/client-pack";

import { ensureBeaconSession, getStoredBeaconSession } from "./beacon-session";
import { getLocalManifest } from "./local-manifest";
import { isTauri } from "./tauri";

export interface LoadoutTarget {
  /** The beacon web app origin (scheme + host [+ port]) from the play link. */
  beaconOrigin: string;
  loadoutId: string;
}

/**
 * The loadout manifest URL on a beacon's web app. Matches `@beacon/launch`'s
 * `manifestUrl` and the apps/web route `/i/<id>/manifest.json`. Carries no
 * credential — access is authorized by the bearer session on the request.
 */
export function loadoutManifestUrl(target: LoadoutTarget): string {
  return new URL(
    `/i/${encodeURIComponent(target.loadoutId)}/manifest.json`,
    target.beaconOrigin,
  ).toString();
}

/**
 * Validate an untrusted manifest payload into a `LaunchManifest`, or throw
 * with a readable reason. Applies the launch engine's trust gate
 * (`validateLaunchManifest` — every mod on an allowlisted host with full file
 * metadata, explicit MC version, no duplicates; a `vanilla` manifest must
 * carry no mods or loader build at all) and rejects any mod the permissive
 * coercer had to drop, so a manifest never silently installs a partial set.
 */
export function parseLoadoutManifest(data: unknown): LaunchManifest {
  if (typeof data !== "object" || data === null) {
    throw new Error("Loadout manifest is not an object.");
  }
  const raw = data as Record<string, unknown>;

  if (typeof raw.mcVersion !== "string" || typeof raw.loaderVersion !== "string") {
    throw new Error("Loadout manifest is missing version fields.");
  }
  if (typeof raw.loader !== "string" || !isLaunchLoader(raw.loader)) {
    throw new Error(`Loadout manifest has an unsupported loader: ${String(raw.loader)}.`);
  }
  if (!Array.isArray(raw.mods)) {
    throw new Error("Loadout manifest has no mods list.");
  }

  // Coerce defensively, then refuse if any entry was dropped (a missing slug /
  // versionId): a dropped mod must be an error, not a quietly shorter pack.
  const mods = parseClientMods(raw.mods);
  if (mods.length !== raw.mods.length) {
    throw new Error("Loadout manifest has malformed mod entries.");
  }

  const validation = validateLaunchManifest({
    mcVersion: raw.mcVersion,
    loader: raw.loader,
    loaderVersion: raw.loaderVersion,
    mods,
  });
  if (!validation.ok) {
    throw new Error(`Untrusted or invalid loadout manifest: ${validation.errors.join("; ")}`);
  }

  // The join address is advisory (it only seeds the auto-join), so a missing
  // or malformed one is dropped rather than failing the install.
  const server = parseServerAddress(raw.serverAddress);

  return {
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name : "Client pack",
    summary: typeof raw.summary === "string" ? raw.summary : null,
    mcVersion: raw.mcVersion,
    loader: raw.loader,
    loaderVersion: raw.loaderVersion,
    mods,
    hash: typeof raw.hash === "string" ? raw.hash : "",
    ...(server ? { serverAddress: formatServerAddress(server) } : {}),
  };
}

/**
 * Fetch + validate a loadout's client pack. Throws on a non-2xx response, a
 * transport error, a `BeaconLinkError` (the member can't be authorized — pending
 * approval, revoked, not a member), or a manifest that fails the trust gate; the
 * caller surfaces that to the user. No partial fallback — a beacon either serves
 * a trustworthy pack or the install does not proceed.
 *
 * Auth: try with whatever session is already stored for this beacon (none, for a
 * public/shared loadout). If the beacon answers 401/403, link a member session
 * and retry exactly once. A 401 means a stored token went stale (revoked/expired
 * server-side) → re-link; a 403 with no/again-rejected token surfaces the real
 * membership state via `ensureBeaconSession`.
 */
export async function fetchLoadoutManifest(
  target: LoadoutTarget,
  signal?: AbortSignal,
): Promise<LaunchManifest> {
  const local = getLocalManifest(target);
  if (local) return local;

  const url = loadoutManifestUrl(target);
  const doFetch = isTauri() ? tauriFetch : fetch;

  const stored = isTauri() ? await getStoredBeaconSession(target.beaconOrigin) : null;
  let res = await doFetch(url, { signal, ...authHeaders(stored) });

  if ((res.status === 401 || res.status === 403) && isTauri()) {
    // Need a (fresh) member session. `ensureBeaconSession` links or re-links and
    // throws a `BeaconLinkError` if the member can't be authorized at all.
    const token = await ensureBeaconSession(target.beaconOrigin, {
      forceRelink: Boolean(stored),
    });
    res = await doFetch(url, { signal, ...authHeaders(token) });
  }

  if (!res.ok) {
    throw new Error(`Loadout manifest responded ${res.status}.`);
  }
  return parseLoadoutManifest(await res.json());
}

/** Request init carrying the bearer session, or nothing when there's no token. */
function authHeaders(token: string | null): { headers?: Record<string, string> } {
  return token ? { headers: { Authorization: `Bearer ${token}` } } : {};
}

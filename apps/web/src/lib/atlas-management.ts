import "server-only";

import type {
  BeaconProfilePatch,
  ManagementView,
} from "@thoughts-on-things/beacon-protocol/management";
import {
  authClientId,
  authClientSecret,
  authInternalBaseUrl,
  isAtlasAuthConfigured,
} from "./atlas-auth";

// The beacon's relying-party management client to Atlas.
//
// The single `client_id` / `client_secret` (env) powers login, the heartbeat
// publisher, AND directory management; the operator drives the listing from this
// dashboard, authenticated server-to-server with HTTP Basic over those same
// credentials. Calls resolve their base from `authInternalBaseUrl()` (the auth
// broker's), so a dockerised web container reaches Atlas by service name, not the
// browser URL.

/** HTTP Basic header value for the beacon's registration credentials. */
function basicAuthHeader(): string {
  const token = Buffer.from(
    `${authClientId()}:${authClientSecret()}`,
  ).toString("base64");
  return `Basic ${token}`;
}

/**
 * Fetch this beacon's full management view from Atlas. Null when the broker
 * isn't configured or the call fails, so a page renders a clear "not configured"
 * / "unreachable" state instead of throwing.
 */
export async function getBeaconManagement(): Promise<ManagementView | null> {
  if (!isAtlasAuthConfigured()) return null;
  try {
    const res = await fetch(`${authInternalBaseUrl()}/api/auth/beacon/me`, {
      headers: { authorization: basicAuthHeader() },
      cache: "no-store",
    });
    if (!res.ok) {
      console.warn(
        `[atlas-management] GET /me failed: ${res.status} ${res.statusText}`,
      );
      return null;
    }
    return (await res.json()) as ManagementView;
  } catch (err) {
    console.warn(
      "[atlas-management] GET /me unreachable:",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

/**
 * Apply a profile patch to this beacon's Atlas record. The caller validates
 * `patch` with `beaconProfilePatchSchema`; Atlas re-validates server-side and
 * returns the updated view on success.
 */
export async function updateBeaconManagement(
  patch: BeaconProfilePatch,
): Promise<{ ok: true; view: ManagementView } | { ok: false; error: string }> {
  if (!isAtlasAuthConfigured()) {
    return { ok: false, error: "Atlas auth is not configured." };
  }
  let res: Response;
  try {
    res = await fetch(`${authInternalBaseUrl()}/api/auth/beacon/me`, {
      method: "PATCH",
      headers: {
        authorization: basicAuthHeader(),
        "content-type": "application/json",
      },
      body: JSON.stringify(patch),
      cache: "no-store",
    });
  } catch (err) {
    return {
      ok: false,
      error: `Couldn't reach Atlas: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const json = (await res.json()) as { error?: string; message?: string };
      detail = json.error ?? json.message ?? detail;
    } catch {
      /* keep status */
    }
    if (res.status === 401) detail = "Atlas rejected the beacon credentials.";
    else if (res.status === 404) detail = "This beacon isn't registered with Atlas.";
    else if (res.status === 400) detail = `Atlas rejected the changes: ${detail}`;
    return { ok: false, error: detail };
  }
  const view = (await res.json()) as ManagementView;
  return { ok: true, view };
}

/** Convenience wrapper to flip just the public-listing visibility on Atlas. */
export async function setBeaconListed(
  listed: boolean,
): Promise<{ ok: true; view: ManagementView } | { ok: false; error: string }> {
  const result = await updateBeaconManagement({ listed });
  return result.ok ? { ok: true, view: result.view } : result;
}

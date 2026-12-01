/**
 * The launcher's first-party Beacon session — what makes launcher "play" equal
 * to web "play".
 *
 * A beacon serves member-only loadout manifests to approved members. The web app
 * proves membership with its session cookie; the launcher has none, so it links
 * a real Beacon session, silently:
 *
 *   1. `GET <beacon>/auth/launcher/start` → the Atlas issuer, this beacon's
 *      public client id, and a one-time nonce (in a signed `attempt`).
 *   2. The launcher already signed into Microsoft itself, so it hands its
 *      short-lived Microsoft access token to ATLAS (the broker that verifies
 *      every web login) at `POST <issuer>/api/auth/beacon/launcher/assert`, and
 *      gets back a signed identity assertion carrying that nonce. The token
 *      reaches only Atlas + Microsoft — never the Beacon.
 *   3. `POST <beacon>/auth/launcher/session` with the assertion → the beacon
 *      verifies it against Atlas's JWKS (same as a web login), resolves
 *      membership, and, for an approved member, mints a launcher session token.
 *
 * The token is stored in the OS keychain (per beacon origin, via the Rust
 * `beacon_session_*` commands) and presented as `Authorization: Bearer` on every
 * manifest/download. It's user-scoped (one link covers every loadout on that
 * beacon) and revoked the instant the member's status changes — so it never goes
 * stale the way the old per-loadout handoff token did. A rejected token just
 * re-links; there is no dead end.
 */
import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

import { acquireMicrosoftAccessToken } from "./auth";
import { isTrustedAtlasOrigin } from "./atlas";
import { osClass } from "./os";
import { isTauri } from "./tauri";

/** Why a link attempt could not produce a session — each maps to actionable UI. */
export type BeaconLinkCode =
  | "not-desktop" // running in the browser preview (no Tauri)
  | "unconfigured" // the beacon hasn't set up Atlas sign-in
  | "untrusted-broker" // the beacon named an Atlas the launcher doesn't trust
  | "not-signed-in" // no Microsoft account in the launcher
  | "unverified" // Atlas couldn't verify the Minecraft identity
  | "pending" // member exists but awaits approval
  | "revoked" // member's access was revoked
  | "no-account" // not a member of this beacon yet
  | "failed"; // transport / unexpected

export class BeaconLinkError extends Error {
  constructor(
    readonly code: BeaconLinkCode,
    message: string,
    /** A web URL the user can open to resolve it (join / pending), when known. */
    readonly webUrl?: string,
  ) {
    super(message);
    this.name = "BeaconLinkError";
  }
}

// Avoid a keychain round-trip on every manifest fetch within a run.
const cache = new Map<string, string>();

/** The stored session token for a beacon, or null — WITHOUT linking. Callers
 *  that can tolerate an unauthenticated request (a public/shared loadout) use
 *  this so they don't force a link they may not need. */
export async function getStoredBeaconSession(origin: string): Promise<string | null> {
  const cached = cache.get(origin);
  if (cached) return cached;
  if (!isTauri()) return null;
  try {
    const token = await invoke<string | null>("beacon_session_get", { origin });
    if (token) cache.set(origin, token);
    return token ?? null;
  } catch {
    return null;
  }
}

async function writeStored(origin: string, token: string): Promise<void> {
  cache.set(origin, token);
  if (!isTauri()) return;
  try {
    await invoke("beacon_session_set", { origin, token });
  } catch {
    // A keychain write failure isn't fatal — the in-memory token still serves
    // this run; the next run just re-links.
  }
}

/** Forget the stored session for a beacon (after a 401, or a per-beacon sign-out). */
export async function clearBeaconSession(origin: string): Promise<void> {
  cache.delete(origin);
  if (!isTauri()) return;
  try {
    await invoke("beacon_session_clear", { origin });
  } catch {
    // Already gone / keychain unreachable — the cache is cleared regardless.
  }
}

interface LinkStart {
  issuer: string;
  clientId: string;
  nonce: string;
  attempt: string;
}

interface SessionReply {
  status?: string;
  sessionToken?: string;
  joinUrl?: string;
}

/** A human label for this device, stored alongside the session so a beacon could
 *  list/revoke linked launchers (e.g. "Beacon Launcher on macOS"). */
function deviceLabel(): string {
  const os = osClass();
  const name = os === "mac" ? "macOS" : os === "win" ? "Windows" : "Linux";
  return `Beacon Launcher on ${name}`;
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return tauriFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Run the full silent link and store the resulting session. Throws a
 *  `BeaconLinkError` (never returns a falsy token) on any failure. */
async function linkBeaconSession(origin: string): Promise<string> {
  if (!isTauri()) {
    throw new BeaconLinkError("not-desktop", "Linking is only available in the desktop app.");
  }

  // 1. Ask the beacon where to verify identity + get a nonce.
  let start: LinkStart;
  try {
    const res = await tauriFetch(new URL("/auth/launcher/start", origin).toString());
    if (res.status === 503) {
      throw new BeaconLinkError(
        "unconfigured",
        "This server hasn’t set up Minecraft sign-in yet.",
      );
    }
    if (!res.ok) {
      throw new BeaconLinkError("failed", `Couldn’t reach this server (responded ${res.status}).`);
    }
    start = (await res.json()) as LinkStart;
  } catch (err) {
    if (err instanceof BeaconLinkError) throw err;
    throw new BeaconLinkError("failed", "Couldn’t reach this server to sign in.");
  }
  if (!start.issuer || !start.clientId || !start.nonce || !start.attempt) {
    throw new BeaconLinkError("failed", "This server returned an invalid sign-in response.");
  }

  // SECURITY: `start.issuer` is named by the beacon, and the beacon origin came
  // from an attacker-controllable `beacon://play?host=` link. Refuse to send the
  // Microsoft access token to anything but the Atlas this launcher trusts — a
  // crafted beacon must not be able to redirect the token to its own server.
  if (!isTrustedAtlasOrigin(start.issuer)) {
    throw new BeaconLinkError(
      "untrusted-broker",
      "This server uses a sign-in broker the launcher doesn’t trust.",
    );
  }

  // 2. Verify the launcher's Minecraft identity through Atlas (token → Atlas
  //    only, and only the TRUSTED Atlas checked above). The Microsoft access
  //    token never touches the beacon.
  const msToken = await acquireMicrosoftAccessToken();
  if (!msToken) {
    throw new BeaconLinkError("not-signed-in", "Sign in with Microsoft in the launcher first.");
  }

  let assertion: string;
  try {
    const res = await postJson(
      new URL("/api/auth/beacon/launcher/assert", start.issuer).toString(),
      { client_id: start.clientId, nonce: start.nonce, microsoft_access_token: msToken },
    );
    if (!res.ok) {
      throw new BeaconLinkError(
        "unverified",
        "Couldn’t verify your Minecraft account. Try signing in again.",
      );
    }
    const json = (await res.json()) as { identity_assertion?: string };
    if (!json.identity_assertion) {
      throw new BeaconLinkError("unverified", "Identity verification returned nothing.");
    }
    assertion = json.identity_assertion;
  } catch (err) {
    if (err instanceof BeaconLinkError) throw err;
    throw new BeaconLinkError("failed", "Couldn’t reach the sign-in broker.");
  }

  // 3. Trade the assertion for a Beacon session.
  let reply: SessionReply;
  let ok: boolean;
  try {
    const res = await postJson(new URL("/auth/launcher/session", origin).toString(), {
      assertion,
      attempt: start.attempt,
      label: deviceLabel(),
    });
    ok = res.ok;
    reply = (await res.json().catch(() => ({}))) as SessionReply;
  } catch {
    throw new BeaconLinkError("failed", "Couldn’t reach this server to finish signing in.");
  }

  if (ok && reply.sessionToken) {
    await writeStored(origin, reply.sessionToken);
    return reply.sessionToken;
  }
  switch (reply.status) {
    case "pending":
      throw new BeaconLinkError(
        "pending",
        "Your membership is waiting for an admin to approve it.",
        reply.joinUrl,
      );
    case "revoked":
      throw new BeaconLinkError("revoked", "Your access to this server was revoked.", reply.joinUrl);
    case "no-account":
      throw new BeaconLinkError(
        "no-account",
        "You’re not a member of this server yet. Join it on the web, then try again.",
        reply.joinUrl,
      );
    default:
      throw new BeaconLinkError("failed", "Couldn’t sign in to this server.");
  }
}

/**
 * The bearer token for a beacon: the stored session if present, otherwise a
 * freshly linked one. `forceRelink` drops the stored token first (used after a
 * 401, when the stored session was revoked/expired server-side).
 */
export async function ensureBeaconSession(
  origin: string,
  opts: { forceRelink?: boolean } = {},
): Promise<string> {
  if (opts.forceRelink) {
    await clearBeaconSession(origin);
  } else {
    const stored = await getStoredBeaconSession(origin);
    if (stored) return stored;
  }
  return linkBeaconSession(origin);
}

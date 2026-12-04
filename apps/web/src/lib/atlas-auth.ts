import "server-only";

import {
  ACCEPTED_EDITIONS_PARAM,
  beaconAudience,
  verifyIdentityAssertion,
  type VerifiedBeaconIdentity,
} from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { requireEnv } from "@beacon/shared/util";
import type { JWK } from "jose";

// Beacon's relying-party client for the Atlas auth broker. Beacon never talks to
// Microsoft: it sends the browser to Atlas, then (server-side) exchanges a
// one-time code for a signed identity assertion and verifies it against Atlas's
// published JWKS. See docs/AUTH_BROKER.md.

/** Canonical public origin of this Beacon (custom domain, Tailscale URL, or
 *  localhost). The redirect URI registered with Atlas is derived from it. */
export function publicAppUrl(): string {
  return requireEnv("PUBLIC_APP_URL").replace(/\/+$/, "");
}

/** The Atlas issuer — the browser-facing authorize base AND the `iss` claim
 *  Beacon verifies. Must match exactly what Atlas signs. */
export function authIssuer(): string {
  return requireEnv("BEACON_AUTH_ISSUER").replace(/\/+$/, "");
}

/** Server-side base for the token + JWKS fetches. In Docker the web container
 *  cannot reach the browser-facing issuer URL, so `BEACON_AUTH_INTERNAL_URL`
 *  (e.g. `http://atlas:3100`) overrides it for server-to-server calls. The `iss`
 *  claim is still verified against `authIssuer()`, so the two may differ in
 *  host but must name the same Atlas. Defaults to the issuer when unset. */
export function authInternalBaseUrl(): string {
  const internal = process.env.BEACON_AUTH_INTERNAL_URL?.trim();
  return (internal || authIssuer()).replace(/\/+$/, "");
}

export function authClientId(): string {
  return requireEnv("BEACON_AUTH_CLIENT_ID");
}

export function authClientSecret(): string {
  return requireEnv("BEACON_AUTH_CLIENT_SECRET");
}

/** The single redirect URI this Beacon uses; registered with Atlas verbatim. */
export function atlasRedirectUri(): string {
  return `${publicAppUrl()}/auth/atlas/callback`;
}

/** True when the broker env is present. Sign-in surfaces gate on this so a
 *  half-provisioned Beacon shows a clear message instead of a broken button. */
export function isAtlasAuthConfigured(): boolean {
  return Boolean(
    process.env.PUBLIC_APP_URL &&
      process.env.BEACON_AUTH_ISSUER &&
      process.env.BEACON_AUTH_CLIENT_ID &&
      process.env.BEACON_AUTH_CLIENT_SECRET,
  );
}

/** Build the Atlas authorization URL the browser is sent to. */
export function buildAtlasStartUrl(args: {
  state: string;
  nonce: string;
  codeChallenge: string;
  /** Ask Atlas for Bedrock identities too (crossplay is on). */
  acceptBedrock?: boolean;
}): string {
  const url = new URL(`${authIssuer()}/auth/beacon/start`);
  url.searchParams.set("client_id", authClientId());
  url.searchParams.set("redirect_uri", atlasRedirectUri());
  url.searchParams.set("state", args.state);
  url.searchParams.set("nonce", args.nonce);
  url.searchParams.set("code_challenge", args.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (args.acceptBedrock) {
    url.searchParams.set(ACCEPTED_EDITIONS_PARAM, "java,bedrock");
  }
  return url.toString();
}

export class AtlasExchangeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AtlasExchangeError";
  }
}

/** Exchange a one-time code for a signed identity assertion (server-to-server). */
export async function exchangeCodeForAssertion(
  code: string,
  codeVerifier: string,
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: authClientId(),
    client_secret: authClientSecret(),
    redirect_uri: atlasRedirectUri(),
    code_verifier: codeVerifier,
  });
  let res: Response;
  try {
    res = await fetch(`${authInternalBaseUrl()}/api/auth/beacon/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      cache: "no-store",
    });
  } catch (err) {
    throw new AtlasExchangeError(
      "broker-unreachable",
      `could not reach Atlas token endpoint: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  if (!res.ok) {
    let detail = String(res.status);
    try {
      const json = (await res.json()) as { error?: string; error_description?: string };
      detail = json.error_description ?? json.error ?? detail;
    } catch {
      /* keep status */
    }
    throw new AtlasExchangeError("token-exchange-failed", detail);
  }
  const json = (await res.json()) as { identity_assertion?: string };
  if (!json.identity_assertion) {
    throw new AtlasExchangeError("no-assertion", "token response had no identity_assertion");
  }
  return json.identity_assertion;
}

// JWKS is fetched once and cached briefly: it rotates rarely, and a stale cache
// still verifies via `kid` selection across a rotation.
interface CachedJwks {
  keys: JWK[];
  fetchedAt: number;
}
const JWKS_TTL_MS = 5 * 60_000;
declare global {
  var __beaconAtlasJwks: CachedJwks | undefined;
}

async function fetchJwks(): Promise<{ keys: JWK[] }> {
  const cached = globalThis.__beaconAtlasJwks;
  if (cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) {
    return { keys: cached.keys };
  }
  const res = await fetch(`${authInternalBaseUrl()}/api/auth/beacon/jwks`, {
    cache: "no-store",
  });
  if (!res.ok) {
    if (cached) return { keys: cached.keys }; // serve stale rather than fail
    throw new AtlasExchangeError("jwks-unavailable", `JWKS fetch failed: ${res.status}`);
  }
  const json = (await res.json()) as { keys?: JWK[] };
  const keys = Array.isArray(json.keys) ? json.keys : [];
  globalThis.__beaconAtlasJwks = { keys, fetchedAt: Date.now() };
  return { keys };
}

/** Verify an identity assertion against Atlas's JWKS, issuer, audience, and the
 *  nonce minted for this attempt. Throws on any failure. */
export async function verifyAssertion(
  assertion: string,
  expectedNonce: string,
): Promise<VerifiedBeaconIdentity> {
  const jwks = await fetchJwks();
  return verifyIdentityAssertion(assertion, {
    jwks,
    issuer: authIssuer(),
    clientId: authClientId(),
    expectedNonce,
  });
}

export { beaconAudience };

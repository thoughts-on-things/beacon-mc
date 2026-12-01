// Atlas auth broker protocol primitives, shared by both sides of the flow.
//
// Atlas is the broker: it owns Microsoft/Xbox/Minecraft verification and signs
// a short-lived *identity assertion* (a JWT) naming a verified Minecraft
// account for one Beacon relying party. Beacon is the relying party: it
// generates the PKCE/state/nonce, sends the browser to Atlas, then exchanges a
// one-time code for the assertion and verifies it against Atlas's published
// JWKS. Neither Microsoft, Xbox, nor Minecraft tokens ever reach Beacon.
//
// This module is the single definition of the wire contract: the claim shape,
// the PKCE rules, the token/code/nonce generators, and the JWT sign/verify
// pair. Atlas signs; Beacon verifies; both import this so the two halves can
// never drift. It is deliberately storage- and HTTP-agnostic — the DB tables
// live in Atlas, the route handlers live in each app.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  SignJWT,
  jwtVerify,
  importJWK,
  exportJWK,
  generateKeyPair,
  calculateJwkThumbprint,
  createLocalJWKSet,
  errors as joseErrors,
  type JWK,
} from "jose";
import {
  floodgateUuidFromXuid,
  isValidXuid,
  type McEdition,
} from "./floodgate.js";

/** EdDSA over Ed25519. Small keys, fast verify, well supported by jose. */
export const IDENTITY_ASSERTION_ALG = "EdDSA";

/** Identity assertions are presented once, server-to-server, immediately after
 *  the code exchange. A tight TTL bounds replay if one ever leaks. */
export const IDENTITY_ASSERTION_TTL_SECONDS = 300;

/** One-time authorization codes are redeemed by the Beacon server within a
 *  second or two of the browser returning. Keep the window short. */
export const AUTH_CODE_TTL_SECONDS = 120;

/** A login attempt spans the Microsoft round-trip (and a human reading the
 *  consent screen). Ten minutes covers a slow sign-in without leaving stale
 *  rows around forever. */
export const LOGIN_ATTEMPT_TTL_SECONDS = 600;

/** Query parameter a beacon adds to `/auth/beacon/start` to say which
 *  editions it admits (`java,bedrock`). Absent means Java only, so a beacon
 *  that predates crossplay never receives a Bedrock identity. */
export const ACCEPTED_EDITIONS_PARAM = "editions";

export function parseAcceptedEditions(raw: string | null | undefined): {
  acceptBedrock: boolean;
} {
  const editions = (raw ?? "").split(",").map((e) => e.trim().toLowerCase());
  return { acceptBedrock: editions.includes("bedrock") };
}

/** The `aud` claim of an identity assertion: scoped to exactly one client. */
export function beaconAudience(clientId: string): string {
  return `beacon:${clientId}`;
}

/** The `sub` claim: a stable Minecraft identity, never a Microsoft account. */
export function minecraftSubject(mcUuid: string): string {
  return `minecraft:${mcUuid}`;
}

/** URL-safe random token (base64url, no padding). 32 bytes by default. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** SHA-256 of a token, hex-encoded: the form stored for codes and secrets so
 *  the raw value never lives at rest. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Constant-time comparison of a presented token against a stored SHA-256. */
export function verifyTokenHash(presented: string, storedHash: string): boolean {
  const a = Buffer.from(hashToken(presented), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

// ── PKCE (RFC 7636) ────────────────────────────────────────────────────────

export const PKCE_METHODS = ["S256", "plain"] as const;
export type PkceMethod = (typeof PKCE_METHODS)[number];

/** Generate a PKCE code verifier (43–128 chars of base64url entropy). */
export function generateCodeVerifier(): string {
  return randomBytes(32).toString("base64url");
}

/** Derive the S256 code challenge: base64url(SHA-256(verifier)). */
export function codeChallengeS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * Verify a presented PKCE verifier against the stored challenge. S256 is the
 * only method Beacon should ever send; `plain` is accepted defensively but a
 * compliant relying party never uses it.
 */
export function verifyCodeChallenge(
  verifier: string,
  challenge: string,
  method: PkceMethod,
): boolean {
  const derived = method === "S256" ? codeChallengeS256(verifier) : verifier;
  const a = Buffer.from(derived);
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isPkceMethod(value: string): value is PkceMethod {
  return (PKCE_METHODS as readonly string[]).includes(value);
}

// ── Identity assertion (signed JWT) ─────────────────────────────────────────

/**
 * The verified-identity claims Atlas signs and Beacon trusts. `iss` is the
 * Atlas issuer URL; `aud` is `beacon:<client_id>`; `sub` is `minecraft:<uuid>`.
 * `mc_uuid`/`mc_username` are surfaced as first-class claims so Beacon does not
 * have to parse `sub`. A Bedrock identity also carries `mc_edition: "bedrock"`
 * and the Xbox `xuid`; `mc_uuid`/`mc_username` are then the Floodgate UUID and
 * in-game name. An assertion without `mc_edition` is a Java identity.
 */
export interface BeaconIdentityClaims {
  iss: string;
  aud: string;
  sub: string;
  nonce: string;
  mc_uuid: string;
  mc_username: string;
  mc_edition?: McEdition;
  xuid?: string;
  iat: number;
  exp: number;
}

export interface VerifiedBeaconIdentity {
  mcUuid: string;
  mcUsername: string;
  edition: McEdition;
  /** Set only for a Bedrock identity. */
  xuid: string | null;
  nonce: string;
  subject: string;
}

/** A private signing key plus the `kid` that pins it in the JWKS. */
export interface SigningKey {
  privateJwk: JWK;
  kid: string;
}

/**
 * Sign an identity assertion. The caller supplies the non-temporal facts; this
 * stamps `iat`/`exp` using `nowSeconds` (injectable for tests) and the shared
 * TTL, then signs with EdDSA. The `kid` lands in the protected header so a
 * verifier can select the right key from the JWKS even across a key rotation.
 */
export async function signIdentityAssertion(
  key: SigningKey,
  claims: {
    issuer: string;
    clientId: string;
    mcUuid: string;
    mcUsername: string;
    nonce: string;
    /** Bedrock identities only; Java assertions omit both claims, exactly as
     *  before crossplay existed. */
    bedrock?: { xuid: string };
  },
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const privateKey = await importJWK(key.privateJwk, IDENTITY_ASSERTION_ALG);
  const exp = nowSeconds + IDENTITY_ASSERTION_TTL_SECONDS;
  return new SignJWT({
    nonce: claims.nonce,
    mc_uuid: claims.mcUuid,
    mc_username: claims.mcUsername,
    ...(claims.bedrock
      ? { mc_edition: "bedrock", xuid: claims.bedrock.xuid }
      : {}),
  })
    .setProtectedHeader({ alg: IDENTITY_ASSERTION_ALG, kid: key.kid, typ: "JWT" })
    .setIssuer(claims.issuer)
    .setAudience(beaconAudience(claims.clientId))
    .setSubject(minecraftSubject(claims.mcUuid))
    .setIssuedAt(nowSeconds)
    .setExpirationTime(exp)
    .sign(privateKey);
}

export class IdentityAssertionError extends Error {
  constructor(
    readonly code:
      | "invalid-signature"
      | "expired"
      | "issuer-mismatch"
      | "audience-mismatch"
      | "nonce-mismatch"
      | "malformed",
    message: string,
  ) {
    super(message);
    this.name = "IdentityAssertionError";
  }
}

/**
 * Verify an identity assertion against Atlas's JWKS. Checks signature, issuer,
 * audience (`beacon:<client_id>`), expiry, and — when `expectedNonce` is given
 * — that the nonce matches the one Beacon minted for this attempt. Throws an
 * `IdentityAssertionError` with a stable `code` on any failure so callers can
 * branch without string-matching.
 */
export async function verifyIdentityAssertion(
  token: string,
  opts: {
    jwks: { keys: JWK[] };
    issuer: string;
    clientId: string;
    expectedNonce?: string;
  },
): Promise<VerifiedBeaconIdentity> {
  const keyset = createLocalJWKSet(opts.jwks);
  let payload: BeaconIdentityClaims;
  try {
    const result = await jwtVerify(token, keyset, {
      issuer: opts.issuer,
      audience: beaconAudience(opts.clientId),
      algorithms: [IDENTITY_ASSERTION_ALG],
    });
    payload = result.payload as unknown as BeaconIdentityClaims;
  } catch (err) {
    if (err instanceof joseErrors.JWTExpired) {
      throw new IdentityAssertionError("expired", "identity assertion expired");
    }
    if (err instanceof joseErrors.JWTClaimValidationFailed) {
      const claim = (err as { claim?: string }).claim;
      if (claim === "iss") {
        throw new IdentityAssertionError("issuer-mismatch", "issuer mismatch");
      }
      if (claim === "aud") {
        throw new IdentityAssertionError("audience-mismatch", "audience mismatch");
      }
    }
    if (
      err instanceof joseErrors.JWSSignatureVerificationFailed ||
      err instanceof joseErrors.JWKSNoMatchingKey
    ) {
      throw new IdentityAssertionError(
        "invalid-signature",
        "identity assertion signature did not verify",
      );
    }
    throw new IdentityAssertionError(
      "malformed",
      err instanceof Error ? err.message : "malformed identity assertion",
    );
  }

  if (typeof payload.mc_uuid !== "string" || typeof payload.mc_username !== "string") {
    throw new IdentityAssertionError(
      "malformed",
      "identity assertion missing mc_uuid/mc_username",
    );
  }
  const edition = payload.mc_edition ?? "java";
  let xuid: string | null = null;
  if (edition === "bedrock") {
    // The Floodgate UUID must be the one this XUID derives, so a Bedrock
    // assertion can never name an arbitrary (e.g. a Java) account.
    if (
      typeof payload.xuid !== "string" ||
      !isValidXuid(payload.xuid) ||
      floodgateUuidFromXuid(payload.xuid) !== payload.mc_uuid
    ) {
      throw new IdentityAssertionError(
        "malformed",
        "bedrock identity assertion has a bad xuid",
      );
    }
    xuid = payload.xuid;
  } else if (edition !== "java") {
    throw new IdentityAssertionError("malformed", "unknown mc_edition");
  }
  if (opts.expectedNonce !== undefined && payload.nonce !== opts.expectedNonce) {
    throw new IdentityAssertionError("nonce-mismatch", "nonce mismatch");
  }

  return {
    mcUuid: payload.mc_uuid,
    mcUsername: payload.mc_username,
    edition,
    xuid,
    nonce: payload.nonce,
    subject: payload.sub,
  };
}

// ── Key material ─────────────────────────────────────────────────────────────

/**
 * Generate a fresh EdDSA signing key as a JWK pair, with a `kid` derived from
 * the public-key thumbprint (RFC 7638) so the id is stable for a given key and
 * survives serialisation. Used by the CLI/dev seed to mint Atlas's broker key.
 */
export async function generateSigningKey(): Promise<{
  privateJwk: JWK;
  publicJwk: JWK;
  kid: string;
}> {
  const { privateKey, publicKey } = await generateKeyPair(IDENTITY_ASSERTION_ALG, {
    crv: "Ed25519",
    extractable: true,
  });
  const privateJwk = await exportJWK(privateKey);
  const publicJwk = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(publicJwk);
  return {
    privateJwk: { ...privateJwk, kid, use: "sig", alg: IDENTITY_ASSERTION_ALG },
    publicJwk: { ...publicJwk, kid, use: "sig", alg: IDENTITY_ASSERTION_ALG },
    kid,
  };
}

/**
 * Derive the public JWK (and a JWKS) from a private signing JWK. Atlas serves
 * the result at its JWKS endpoint; the private fields (`d`) are stripped.
 */
export async function publicJwksFromPrivate(privateJwk: JWK): Promise<{
  kid: string;
  publicJwk: JWK;
  jwks: { keys: JWK[] };
}> {
  // Strip the private scalar; keep the public curve point and metadata.
  const { d: _d, ...rest } = privateJwk;
  const publicJwk: JWK = { ...rest, use: "sig", alg: IDENTITY_ASSERTION_ALG };
  const kid = privateJwk.kid ?? (await calculateJwkThumbprint(publicJwk));
  publicJwk.kid = kid;
  return { kid, publicJwk, jwks: { keys: [publicJwk] } };
}

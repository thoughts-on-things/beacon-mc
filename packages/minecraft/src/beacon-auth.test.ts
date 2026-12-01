import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTH_CODE_TTL_SECONDS,
  IDENTITY_ASSERTION_TTL_SECONDS,
  IdentityAssertionError,
  beaconAudience,
  codeChallengeS256,
  generateCodeVerifier,
  generateSigningKey,
  hashToken,
  minecraftSubject,
  parseAcceptedEditions,
  publicJwksFromPrivate,
  randomToken,
  signIdentityAssertion,
  verifyCodeChallenge,
  verifyIdentityAssertion,
  verifyTokenHash,
} from "./beacon-auth.js";

const CLIENT_ID = "client-abc";
const ISSUER = "https://beacon-mc.io";
const MC_UUID = "11111111-2222-3333-4444-555555555555";
const MC_USERNAME = "Steve";

async function freshKey() {
  const { privateJwk, kid } = await generateSigningKey();
  return { privateJwk, kid };
}

test("round-trips a signed identity assertion", async () => {
  const key = await freshKey();
  const token = await signIdentityAssertion(key, {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    mcUuid: MC_UUID,
    mcUsername: MC_USERNAME,
    nonce: "nonce-1",
  });

  const { jwks } = await publicJwksFromPrivate(key.privateJwk);
  const identity = await verifyIdentityAssertion(token, {
    jwks,
    issuer: ISSUER,
    clientId: CLIENT_ID,
    expectedNonce: "nonce-1",
  });

  assert.equal(identity.mcUuid, MC_UUID);
  assert.equal(identity.mcUsername, MC_USERNAME);
  assert.equal(identity.nonce, "nonce-1");
  assert.equal(identity.subject, minecraftSubject(MC_UUID));
});

test("rejects a wrong audience", async () => {
  const key = await freshKey();
  const token = await signIdentityAssertion(key, {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    mcUuid: MC_UUID,
    mcUsername: MC_USERNAME,
    nonce: "n",
  });
  const { jwks } = await publicJwksFromPrivate(key.privateJwk);
  await assert.rejects(
    () =>
      verifyIdentityAssertion(token, {
        jwks,
        issuer: ISSUER,
        clientId: "different-client",
      }),
    (err: unknown) =>
      err instanceof IdentityAssertionError && err.code === "audience-mismatch",
  );
});

test("rejects a wrong issuer", async () => {
  const key = await freshKey();
  const token = await signIdentityAssertion(key, {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    mcUuid: MC_UUID,
    mcUsername: MC_USERNAME,
    nonce: "n",
  });
  const { jwks } = await publicJwksFromPrivate(key.privateJwk);
  await assert.rejects(
    () =>
      verifyIdentityAssertion(token, {
        jwks,
        issuer: "https://evil.example.com",
        clientId: CLIENT_ID,
      }),
    (err: unknown) =>
      err instanceof IdentityAssertionError && err.code === "issuer-mismatch",
  );
});

test("rejects a nonce mismatch", async () => {
  const key = await freshKey();
  const token = await signIdentityAssertion(key, {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    mcUuid: MC_UUID,
    mcUsername: MC_USERNAME,
    nonce: "minted-nonce",
  });
  const { jwks } = await publicJwksFromPrivate(key.privateJwk);
  await assert.rejects(
    () =>
      verifyIdentityAssertion(token, {
        jwks,
        issuer: ISSUER,
        clientId: CLIENT_ID,
        expectedNonce: "different-nonce",
      }),
    (err: unknown) =>
      err instanceof IdentityAssertionError && err.code === "nonce-mismatch",
  );
});

test("rejects an expired assertion", async () => {
  const key = await freshKey();
  const longAgo = Math.floor(Date.now() / 1000) - IDENTITY_ASSERTION_TTL_SECONDS - 60;
  const token = await signIdentityAssertion(
    key,
    {
      issuer: ISSUER,
      clientId: CLIENT_ID,
      mcUuid: MC_UUID,
      mcUsername: MC_USERNAME,
      nonce: "n",
    },
    longAgo,
  );
  const { jwks } = await publicJwksFromPrivate(key.privateJwk);
  await assert.rejects(
    () => verifyIdentityAssertion(token, { jwks, issuer: ISSUER, clientId: CLIENT_ID }),
    (err: unknown) => err instanceof IdentityAssertionError && err.code === "expired",
  );
});

test("rejects a signature from the wrong key", async () => {
  const signer = await freshKey();
  const other = await freshKey();
  const token = await signIdentityAssertion(signer, {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    mcUuid: MC_UUID,
    mcUsername: MC_USERNAME,
    nonce: "n",
  });
  // Verify against a JWKS that does NOT contain the signer's public key.
  const { jwks } = await publicJwksFromPrivate(other.privateJwk);
  await assert.rejects(
    () => verifyIdentityAssertion(token, { jwks, issuer: ISSUER, clientId: CLIENT_ID }),
    (err: unknown) =>
      err instanceof IdentityAssertionError && err.code === "invalid-signature",
  );
});

test("PKCE S256 challenge verifies and rejects a wrong verifier", () => {
  const verifier = generateCodeVerifier();
  const challenge = codeChallengeS256(verifier);
  assert.ok(verifyCodeChallenge(verifier, challenge, "S256"));
  assert.ok(!verifyCodeChallenge(generateCodeVerifier(), challenge, "S256"));
});

test("token hashing is stable and verifiable, raw never equals hash", () => {
  const token = randomToken();
  const h = hashToken(token);
  assert.notEqual(token, h);
  assert.equal(hashToken(token), h);
  assert.ok(verifyTokenHash(token, h));
  assert.ok(!verifyTokenHash(randomToken(), h));
});

test("audience/subject helpers format as documented", () => {
  assert.equal(beaconAudience("c1"), "beacon:c1");
  assert.equal(minecraftSubject(MC_UUID), `minecraft:${MC_UUID}`);
});

test("auth code TTL is shorter than the assertion TTL", () => {
  // The code is the bridge; it should not outlive the assertion it mints.
  assert.ok(AUTH_CODE_TTL_SECONDS <= IDENTITY_ASSERTION_TTL_SECONDS);
});

test("a Java assertion verifies as edition java with no xuid", async () => {
  const key = await freshKey();
  const token = await signIdentityAssertion(key, {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    mcUuid: MC_UUID,
    mcUsername: MC_USERNAME,
    nonce: "n",
  });
  const { jwks } = await publicJwksFromPrivate(key.privateJwk);
  const identity = await verifyIdentityAssertion(token, {
    jwks,
    issuer: ISSUER,
    clientId: CLIENT_ID,
  });
  assert.equal(identity.edition, "java");
  assert.equal(identity.xuid, null);
});

test("a Bedrock assertion round-trips its edition and xuid", async () => {
  const key = await freshKey();
  const token = await signIdentityAssertion(key, {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    mcUuid: "00000000-0000-0000-0009-01f00bbb28cd",
    mcUsername: ".Cool_Gamer",
    nonce: "n",
    bedrock: { xuid: "2535405290989773" },
  });
  const { jwks } = await publicJwksFromPrivate(key.privateJwk);
  const identity = await verifyIdentityAssertion(token, {
    jwks,
    issuer: ISSUER,
    clientId: CLIENT_ID,
  });
  assert.equal(identity.edition, "bedrock");
  assert.equal(identity.xuid, "2535405290989773");
  assert.equal(identity.mcUsername, ".Cool_Gamer");
});

test("a Bedrock assertion whose UUID isn't derived from its xuid is rejected", async () => {
  const key = await freshKey();
  const token = await signIdentityAssertion(key, {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    // A Java UUID smuggled under a Bedrock claim.
    mcUuid: MC_UUID,
    mcUsername: ".Cool_Gamer",
    nonce: "n",
    bedrock: { xuid: "2535405290989773" },
  });
  const { jwks } = await publicJwksFromPrivate(key.privateJwk);
  await assert.rejects(
    () => verifyIdentityAssertion(token, { jwks, issuer: ISSUER, clientId: CLIENT_ID }),
    (err: unknown) => err instanceof IdentityAssertionError && err.code === "malformed",
  );
});

test("parseAcceptedEditions opts in only on an explicit bedrock entry", () => {
  assert.deepEqual(parseAcceptedEditions(null), { acceptBedrock: false });
  assert.deepEqual(parseAcceptedEditions("java"), { acceptBedrock: false });
  assert.deepEqual(parseAcceptedEditions("java, Bedrock"), { acceptBedrock: true });
});

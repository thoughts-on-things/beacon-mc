import { eq } from "drizzle-orm";

import { IdentityAssertionError } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { userProfile, type Status } from "@beacon/shared/db";

import { db } from "@/db/client";
import { completeAtlasAuth } from "@/lib/atlas-auth-complete";
import { isAtlasAuthConfigured, publicAppUrl, verifyAssertion } from "@/lib/atlas-auth";
import { readLauncherAttempt } from "@/lib/launcher-link";
import { mintLauncherSession } from "@/lib/launcher-session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Step 2 of the silent launcher link — where the launcher trades a verified
// Minecraft identity for a first-party Beacon session, "equal to web".
//
// The model: the launcher resolves its Minecraft identity through Atlas (the
// broker that already verifies every web login), so it presents a SIGNED
// IDENTITY ASSERTION here — the exact JWT shape the web `/auth/atlas/callback`
// receives, signed by the same Atlas key, carrying the nonce Beacon minted at
// `/auth/launcher/start`. Beacon verifies it against Atlas's JWKS (issuer,
// audience `beacon:<client_id>`, expiry, nonce), then runs the SAME membership
// resolution as a web sign-in (`completeAtlasAuth`) and, only for an approved
// member, mints a launcher session. Beacon never sees a Microsoft/Xbox/Minecraft
// token — Atlas does the verification, exactly as it does for the browser flow.
//
//   POST /auth/launcher/session  { assertion, attempt, label? }
//     200 { status: "approved", sessionToken, expiresIn, mcUsername, mcUuid }
//     403 { status: "pending" | "revoked" | "no-account", joinUrl }
//     400/401 { error }
export async function POST(req: Request): Promise<Response> {
  if (!isAtlasAuthConfigured()) {
    return json({ error: "auth-unconfigured" }, 503);
  }

  let body: { assertion?: unknown; attempt?: unknown; label?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return json({ error: "invalid-request" }, 400);
  }
  const assertion = typeof body.assertion === "string" ? body.assertion : "";
  const attemptToken = typeof body.attempt === "string" ? body.attempt : "";
  const label = typeof body.label === "string" ? body.label : null;
  if (!assertion || !attemptToken) {
    return json({ error: "invalid-request" }, 400);
  }

  // Recover the nonce Beacon minted for this link request; bind the assertion to it.
  const attempt = await readLauncherAttempt(attemptToken);
  if (!attempt) {
    return json({ error: "attempt-expired" }, 400);
  }

  let identity;
  try {
    identity = await verifyAssertion(assertion, attempt.nonce);
  } catch (err) {
    const code =
      err instanceof IdentityAssertionError ? `assertion-${err.code}` : "assertion-invalid";
    return json({ error: code }, 401);
  }

  // Resolve-or-create the local account exactly like a web sign-in: returning
  // approved member → straight through; open beacon + no account → created
  // approved; gated beacon + no account → no establishUserId (must join on web).
  const result = await completeAtlasAuth({ flow: "sign-in", identity });
  const userId = result.establishUserId;
  if (!userId) {
    return json({ status: "no-account", joinUrl: `${publicAppUrl()}/sign-in` }, 403);
  }

  // `completeAtlasAuth` can return a userId for a pending/revoked member too
  // (it syncs their identity but does not grant access), so gate on the live
  // status, not merely on having a userId.
  const status = statusFor(userId);
  if (status !== "approved") {
    return json(
      { status: status ?? "pending", joinUrl: `${publicAppUrl()}/pending` },
      403,
    );
  }

  const { token, expiresInSeconds } = mintLauncherSession(userId, label);
  return json(
    {
      status: "approved",
      sessionToken: token,
      expiresIn: expiresInSeconds,
      mcUsername: identity.mcUsername,
      mcUuid: identity.mcUuid,
    },
    200,
  );
}

function statusFor(userId: string): Status | null {
  const rows = db
    .select({ status: userProfile.status })
    .from(userProfile)
    .where(eq(userProfile.userId, userId))
    .limit(1)
    .all();
  return rows[0]?.status ?? null;
}

function json(data: unknown, status: number): Response {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

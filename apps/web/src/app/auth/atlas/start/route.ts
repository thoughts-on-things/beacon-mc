import { NextResponse } from "next/server";
import {
  codeChallengeS256,
  generateCodeVerifier,
  randomToken,
} from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { isBedrockSignInAccepted } from "@beacon/shared/bedrock-crossplay-service";
import { db } from "@/db/client";
import { buildAtlasStartUrl, isAtlasAuthConfigured } from "@/lib/atlas-auth";
import { parseAtlasAuthFlow } from "@/lib/atlas-auth-flow";
import { LOGIN_COOKIE, loginCookieOptions, signLoginAttempt } from "@/lib/atlas-login-cookie";
import { readInviteJoinTicket } from "@/lib/invite-join-ticket";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Begin a Minecraft login. Generates the PKCE verifier, `state`, and `nonce`,
 * stashes them (plus the flow + any invite/claim token) in a signed,
 * HTTP-only cookie set on the redirect response, then sends the browser to
 * Atlas. Beacon never contacts Microsoft — Atlas brokers that.
 *
 * The cookie is set on a `NextResponse` (not via `cookies()` + a bare
 * `Response.redirect`, which does not reliably flush `Set-Cookie`).
 *
 *   GET /auth/atlas/start?flow=sign-in|join|claim|public-join&ticket=<join-ticket>&token=<legacy-or-claim-token>
 */
export async function GET(req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const flow = parseAtlasAuthFlow(q.get("flow"));
  const token = q.get("token") ?? undefined;
  const joinTicket = flow === "join" ? await readInviteJoinTicket(q.get("ticket")) : null;

  if (flow === "join" && !joinTicket && !token) {
    return redirectLocal("/join?error=invite-required");
  }

  if (!isAtlasAuthConfigured()) {
    // Build against PUBLIC_APP_URL, not req.url — Next reports the bind address
    // (0.0.0.0:3000 under HOSTNAME=0.0.0.0) in req.url and absolutizes a relative
    // Location against it, which the browser can't load. PUBLIC_APP_URL may be
    // the unset var here, so fall back to a relative Location when it's missing.
    const base = process.env.PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
    const target = "/sign-in?error=auth-unconfigured";
    return base
      ? NextResponse.redirect(new URL(target, base), 307)
      : new NextResponse(null, { status: 307, headers: { location: target } });
  }

  const state = randomToken(24);
  const nonce = randomToken(24);
  const codeVerifier = generateCodeVerifier();

  const jwt = await signLoginAttempt({
    state,
    nonce,
    codeVerifier,
    flow,
    inviteId: joinTicket?.inviteId,
    token,
  });
  const res = NextResponse.redirect(
    buildAtlasStartUrl({
      state,
      nonce,
      codeChallenge: codeChallengeS256(codeVerifier),
      // With crossplay on, Bedrock-only Xbox accounts can sign in too.
      acceptBedrock: isBedrockSignInAccepted(db),
    }),
  );
  res.cookies.set(LOGIN_COOKIE, jwt, loginCookieOptions());
  return res;
}

function redirectLocal(target: string): Response {
  const base = process.env.PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
  return base
    ? NextResponse.redirect(new URL(target, base), 307)
    : new NextResponse(null, { status: 307, headers: { location: target } });
}

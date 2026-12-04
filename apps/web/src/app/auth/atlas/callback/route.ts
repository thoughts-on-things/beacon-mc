import { NextResponse } from "next/server";
import { IdentityAssertionError } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import {
  AtlasExchangeError,
  exchangeCodeForAssertion,
  publicAppUrl,
  verifyAssertion,
} from "@/lib/atlas-auth";
import {
  type AtlasLoginAttempt,
  LOGIN_COOKIE,
  loginCookieOptions,
  readLoginAttempt,
} from "@/lib/atlas-login-cookie";
import { SESSION_COOKIE, mintSession, sessionCookieOptions } from "@/lib/sessions";
import { completeAtlasAuth } from "@/lib/atlas-auth-complete";
import { WELCOME_COOKIE, welcomeCookieOptions } from "@/lib/welcome-cookie";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Atlas returns the browser here with a one-time `code` (and the `state` we
 * minted). We verify state against the signed login cookie, exchange the code
 * for a signed identity assertion (server-to-server), verify the assertion
 * against Atlas's JWKS, then complete the local flow and mint a first-party
 * session.
 *
 * Every response is a `NextResponse` so the login cookie is cleared and the
 * session cookie is set reliably across the redirect.
 *
 *   GET /auth/atlas/callback?code=...&state=...   (or ?error=...&state=...)
 */
export async function GET(req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const code = q.get("code");
  const state = q.get("state");
  const brokerError = q.get("error");

  const attempt = await readLoginAttempt();

  if (!attempt) {
    return finish("/sign-in?error=login-expired");
  }
  // Bind the response to the attempt we issued.
  if (!state || state !== attempt.state) {
    return finish(errorUrl(attempt, "state-mismatch"));
  }
  if (brokerError || !code) {
    return finish(errorUrl(attempt, brokerError || "no-code"));
  }

  let assertion: string;
  try {
    assertion = await exchangeCodeForAssertion(code, attempt.codeVerifier);
  } catch (err) {
    const reason = err instanceof AtlasExchangeError ? err.code : "exchange-failed";
    return finish(errorUrl(attempt, reason));
  }

  let identity;
  try {
    identity = await verifyAssertion(assertion, attempt.nonce);
  } catch (err) {
    const reason =
      err instanceof IdentityAssertionError ? `assertion-${err.code}` : "assertion-invalid";
    return finish(errorUrl(attempt, reason));
  }

  const result = await completeAtlasAuth({
    flow: attempt.flow,
    inviteId: attempt.inviteId,
    token: attempt.token,
    identity,
  });

  // A ticket flow (join/claim) whose login JUST created the account earned its
  // pass: route the browser through /welcome so the "ticket redeemed" climax
  // plays once, then forwards to the true destination. Plain sign-ins (no
  // ticket), public joins (no ticket), returning members re-using a link
  // (`isNew` false), and failures go straight to where the result points — no
  // unearned celebration.
  const isTicketFlow = attempt.flow === "join" || attempt.flow === "claim";
  const celebrate =
    result.ok && !!result.establishUserId && isTicketFlow && !!result.isNew;
  return finish(
    celebrate ? "/welcome" : result.redirectTo,
    result.establishUserId,
    celebrate,
  );
}

/** Build the redirect response: always clear the login cookie; when an account
 *  was resolved, mint a session and set the session cookie.
 *
 *  The redirect is built against `publicAppUrl()` (the canonical browser-facing
 *  origin), NOT `req.url`: Next reports the server's bind address in `req.url`
 *  (e.g. `0.0.0.0:3000` under HOSTNAME=0.0.0.0) and absolutizes a relative
 *  Location against it, which a browser can't load. */
function finish(
  to: string,
  establishUserId?: string,
  celebrate = false,
): Response {
  const res = NextResponse.redirect(new URL(to, publicAppUrl()), 307);
  // Clear the one-time login cookie.
  res.cookies.set(LOGIN_COOKIE, "", loginCookieOptions(0));
  if (establishUserId) {
    const { token, maxAge } = mintSession(establishUserId);
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(maxAge));
  }
  // Authorize a single play of the /welcome climax. Cleared by /welcome itself.
  if (celebrate) {
    res.cookies.set(WELCOME_COOKIE, "1", welcomeCookieOptions());
  }
  return res;
}

/** Redirect path back to the surface that started this flow, carrying the error. */
function errorUrl(attempt: AtlasLoginAttempt, error: string): string {
  const base =
    attempt.flow === "claim"
      ? `/claim${attempt.token ? `?token=${encodeURIComponent(attempt.token)}` : ""}`
      : attempt.flow === "public-join"
        ? "/sign-in"
      : attempt.flow === "join"
        ? `/join${attempt.token ? `?token=${encodeURIComponent(attempt.token)}` : ""}`
        : "/sign-in";
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}error=${encodeURIComponent(error)}`;
}

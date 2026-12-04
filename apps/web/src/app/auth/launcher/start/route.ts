import { randomToken } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { authClientId, authIssuer, isAtlasAuthConfigured } from "@/lib/atlas-auth";
import { signLauncherAttempt } from "@/lib/launcher-link";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Step 1 of the silent launcher link (see ../session/route.ts for the design).
// The desktop launcher calls this to learn WHERE to get its identity verified
// (the Atlas issuer + this beacon's public client id) and to receive a fresh
// nonce bound into a signed `attempt` token. The launcher then has Atlas sign an
// identity assertion carrying that nonce and posts it back to
// `/auth/launcher/session`. No secret is returned: the client id is public, and
// the attempt token only lets Beacon recover the nonce it minted.
//
//   GET /auth/launcher/start  ->  { issuer, clientId, nonce, attempt }
export async function GET(): Promise<Response> {
  if (!isAtlasAuthConfigured()) {
    return Response.json(
      { error: "auth-unconfigured" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  const nonce = randomToken(24);
  const attempt = await signLauncherAttempt(nonce);

  return Response.json(
    { issuer: authIssuer(), clientId: authClientId(), nonce, attempt },
    { headers: { "cache-control": "no-store" } },
  );
}

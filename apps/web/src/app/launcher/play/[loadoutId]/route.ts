import { NextResponse } from "next/server";

import { buildPlayUri } from "@thoughts-on-things/beacon-protocol/play";
import type { LaunchManifest } from "@beacon/shared/client-pack";

import { db } from "@/db/client";
import {
  beaconMcVersion,
  getServedLoadout,
  isBeaconLaunchable,
  isVanillaPlayLoadoutId,
  loadoutToLaunchManifest,
  vanillaLaunchManifest,
} from "@/lib/client-pack";
import { getOnboardingSettings } from "@/lib/onboarding-settings";
import { getRequestOrigin } from "@/lib/request-origin";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function plainError(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

// Same-origin launcher entry point. The browser follows a normal,
// cookie-authenticated link; Beacon verifies the loadout and, for member-only
// packs, checks the viewer is an approved member (sending a pending/signed-out
// visitor to /pending or /join) before redirecting to the native `beacon://play`
// URL. The launcher then authorizes the manifest with its OWN Beacon session
// (the silent Atlas link), so the deep link carries no credential — this route
// is a friendly pre-check + protocol redirect, not a token mint.
export async function GET(
  req: Request,
  ctx: { params: Promise<{ loadoutId: string }> },
): Promise<Response> {
  const { loadoutId } = await ctx.params;
  const id = loadoutId.trim();
  if (!id) return plainError("loadout is required", 400);

  // The reserved `vanilla` namespace addresses the synthetic stock-client
  // target (no stored loadout): public. Stored loadouts are served as APPLIED
  // (getServedLoadout): a saved-but-unapplied edit must not hand the launcher a
  // pack the running server can't match.
  let manifest: LaunchManifest | null;
  let memberOnly: boolean;
  if (isVanillaPlayLoadoutId(id)) {
    manifest = vanillaLaunchManifest(
      getOnboardingSettings().serverName,
      beaconMcVersion() ?? "",
    );
    memberOnly = false;
  } else {
    const loadout = getServedLoadout(db, id);
    manifest = loadout ? loadoutToLaunchManifest(loadout) : null;
    memberOnly = loadout !== null && !loadout.shared;
  }
  if (!manifest) {
    return plainError("loadout has no launchable client", 404);
  }
  if (!isBeaconLaunchable(manifest)) {
    return plainError("loadout is not launchable in Beacon", 400);
  }

  // Friendly pre-check for a member-only pack: a non-approved visitor is sent to
  // pending/join instead of bouncing off the launcher. The launcher still links
  // its own session, so this is UX, not the access control.
  if (memberOnly) {
    const me = await getCurrentUser();
    if (me?.profile.status !== "approved") {
      return NextResponse.redirect(
        new URL(me ? "/pending" : "/join", req.url),
        303,
      );
    }
  }

  return new Response(null, {
    status: 302,
    headers: {
      location: buildPlayUri({
        beaconOrigin: await getRequestOrigin(),
        loadoutId: id,
      }),
      "cache-control": "no-store",
    },
  });
}

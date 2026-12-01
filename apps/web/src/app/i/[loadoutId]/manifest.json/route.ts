import { NextResponse } from "next/server";

import type { LaunchManifest } from "@beacon/shared/client-pack";

import { db } from "@/db/client";
import { resolveRequester } from "@/lib/requester";
import {
  beaconMcVersion,
  getServedLoadout,
  isVanillaPlayLoadoutId,
  loadoutToLaunchManifest,
  vanillaLaunchManifest,
} from "@/lib/client-pack";
import { getOnboardingSettings } from "@/lib/onboarding-settings";
import { getServerAddress } from "@/lib/server-info";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The launcher's resolve step: a loadout's launch manifest as JSON — the
// client pack snapshot the `.mrpack` is built from (see ../download/route.ts),
// or a vanilla manifest when the loadout has no client pack — so the Beacon
// Launcher can resolve a `beacon://play/<id>?host=<origin>` link to
// exactly what it will install — without unzipping an archive. Same access
// rules as the download: public for a `shared` loadout, otherwise approved
// members only. The desktop launcher has no beacon web cookie, so it presents a
// first-party launcher session (`Authorization: Bearer`, minted by the silent
// Atlas-brokered link in ./auth/launcher/*) that resolves to the same
// `user_profile`. Reads sqlite directly; no Modrinth call, no privileged op.
// The manifest plus the beacon's public join address, when one is configured —
// what lets the launcher boot the client straight onto the server. Omitted
// (not placeholder-faked) on an unconfigured beacon.
function withJoinAddress(manifest: LaunchManifest): LaunchManifest {
  const serverAddress = getServerAddress();
  return serverAddress ? { ...manifest, serverAddress } : manifest;
}

export async function GET(
  req: Request,
  ctx: { params: Promise<{ loadoutId: string }> },
): Promise<Response> {
  const { loadoutId } = await ctx.params;

  // The reserved `vanilla` namespace: the synthetic stock-client manifest for
  // a beacon with no (playable) loadout. Public by design — it carries only
  // the server name + pinned version, the same facts the public /api/play
  // already returns.
  if (isVanillaPlayLoadoutId(loadoutId)) {
    const manifest = vanillaLaunchManifest(
      getOnboardingSettings().serverName,
      beaconMcVersion() ?? "",
    );
    if (!manifest) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    return NextResponse.json(withJoinAddress(manifest), {
      headers: { "cache-control": "no-store" },
    });
  }

  const loadout = getServedLoadout(db, loadoutId);
  if (!loadout) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (!loadout.shared) {
    // Member-only: an approved web session OR an approved launcher session.
    // Both resolve to the same `user_profile.status`, so a linked launcher is
    // treated exactly like a signed-in member and revocation is enforced here.
    const requester = await resolveRequester(req);
    if (requester?.status !== "approved") {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
  }

  // The configured client pack, or its vanilla counterpart when there's
  // nothing to install — the launcher boots the stock client and connects.
  const manifest = loadoutToLaunchManifest(loadout);
  if (!manifest) {
    return NextResponse.json(
      { error: "no launchable client for this loadout" },
      { status: 404 },
    );
  }

  return NextResponse.json(withJoinAddress(manifest), {
    // The pack tracks the live loadout, so never let a CDN/browser pin a stale
    // manifest — the launcher dedupes installs by the pack's own content hash.
    headers: { "cache-control": "no-store" },
  });
}

import { NextResponse } from "next/server";

import { getActiveLoadoutId } from "@beacon/shared/loadouts-service";
import type { ActivePlayTarget } from "@thoughts-on-things/beacon-protocol/play";
import { db } from "@/db/client";
import {
  beaconMcVersion,
  getServedLoadout,
  isBeaconLaunchable,
  loadoutToLaunchManifest,
  vanillaLaunchManifest,
  vanillaPlayLoadoutId,
} from "@/lib/client-pack";
import { getOnboardingSettings } from "@/lib/onboarding-settings";
import { getRequestOrigin } from "@/lib/request-origin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The desktop launcher's Browse → Play resolver. Given a beacon's public web
// origin (which the Atlas directory now carries), the launcher fetches this to
// learn the active loadout's id and whether it can one-click play it — without a
// `beacon://play` deep link. Public + low-sensitivity: the same facts the home
// page's Play button shows. The heavy mod list still comes from the gated
// `/i/<loadoutId>/manifest.json` at launch time. The `shared` flag only tells
// the launcher whether the first manifest fetch can be anonymous; member-only
// manifests can still be authorized through the launcher session path.
//
// A beacon with no active loadout (its first config write is what backfills
// one) — or none with an explicit MC version — still plays: it advertises the
// synthetic vanilla target at its own pinned `MC_VERSION`, so the launcher
// installs the stock client and the player just connects. 404 only when even
// that version isn't an explicit release.
export async function GET(): Promise<Response> {
  const id = getActiveLoadoutId(db);
  const loadout = id ? getServedLoadout(db, id) : null;
  const manifest = loadout ? loadoutToLaunchManifest(loadout) : null;
  if (id && loadout && manifest) {
    const target: ActivePlayTarget = {
      loadoutId: id,
      name: manifest.name,
      summary: manifest.summary,
      loader: manifest.loader,
      mcVersion: manifest.mcVersion,
      launchable: isBeaconLaunchable(manifest),
      shared: loadout.shared,
    };
    return NextResponse.json(target, {
      headers: { "cache-control": "no-store" },
    });
  }

  const fallback = vanillaLaunchManifest(
    getOnboardingSettings().serverName,
    beaconMcVersion() ?? "",
  );
  if (!fallback) {
    return NextResponse.json({ error: "no playable loadout" }, { status: 404 });
  }
  const target: ActivePlayTarget = {
    loadoutId: vanillaPlayLoadoutId(await getRequestOrigin()),
    name: fallback.name,
    summary: null,
    loader: fallback.loader,
    mcVersion: fallback.mcVersion,
    launchable: true,
    shared: true,
  };
  return NextResponse.json(target, {
    headers: { "cache-control": "no-store" },
  });
}

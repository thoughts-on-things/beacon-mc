import { notFound } from "next/navigation";
import { Package } from "lucide-react";

import { db } from "@/db/client";
import { getCurrentUser } from "@/lib/session";
import { getServerInfo } from "@/lib/server-info";
import { getRequestOrigin } from "@/lib/request-origin";
import {
  getServedLoadout,
  isClientPackConfigured,
  loadoutToClientPack,
} from "@/lib/client-pack";
import { launcherDownloadHref } from "@/lib/launcher-download";
import { PageHeader } from "@/components/app-chrome";
import { BrandMark } from "@/components/brand-mark";
import { ClientPackView } from "@/components/client-pack-view";
import { EmptyState } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

// Public, no-login install page for one loadout's client pack — the link an
// operator drops in Discord. Reachable when the loadout is marked `shared`;
// approved members can always preview it (e.g. before sharing). The web app
// is unprivileged and access to the actual server is gated by whitelist +
// Tailscale, so this only exposes the mod list + connect address.
export default async function PublicInstallPage({
  params,
}: {
  params: Promise<{ loadoutId: string }>;
}) {
  const { loadoutId } = await params;
  const loadout = getServedLoadout(db, loadoutId);
  if (!loadout) notFound();

  if (!loadout.shared) {
    const me = await getCurrentUser();
    if (me?.profile.status !== "approved") notFound();
  }

  const info = getServerInfo();
  const beaconOrigin = await getRequestOrigin();
  const pack = loadoutToClientPack(loadout);

  return (
    <div className="app-bg flex min-h-screen flex-col text-foreground">
      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/80 backdrop-blur-xl supports-[backdrop-filter]:bg-background/60">
        <div className="container-app flex h-14 items-center sm:h-16">
          <BrandMark badge="private" />
        </div>
      </header>
      <main className="container-app py-6 sm:py-8 md:py-10">
        <PageHeader
          eyebrow={
            <>
              <Package className="size-3.5" /> Client mods
            </>
          }
          title="Set up your client"
          description="Install these mods before you join, then connect. One-click for most launchers, with a manual path for any."
        />
        {isClientPackConfigured(pack) ? (
          <ClientPackView
            pack={pack}
            address={info.address}
            downloadHref={`/i/${loadoutId}/download`}
            beaconOrigin={beaconOrigin}
            loadoutId={loadoutId}
            requiresLauncherHandoff={!loadout.shared}
            launcherDownloadHref={launcherDownloadHref()}
          />
        ) : (
          <EmptyState
            icon={<Package aria-hidden />}
            title="No client mods needed"
            description={`This server build runs vanilla — just connect to ${info.address}.`}
          />
        )}
      </main>
    </div>
  );
}

import { Cable, Package } from "lucide-react";

import { getActiveLoadoutId } from "@beacon/shared/loadouts-service";
import { db } from "@/db/client";
import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { getRequestOrigin } from "@/lib/request-origin";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import {
  getServedLoadout,
  isClientPackConfigured,
  loadoutToClientPack,
} from "@/lib/client-pack";
import { launcherDownloadHref } from "@/lib/launcher-download";
import { AppChrome, PageHeader } from "@/components/app-chrome";
import { ClientPackView } from "@/components/client-pack-view";
import { JoinInstructions } from "@/components/join-instructions";
import { SectionLabel } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

export default async function InstallGuidePage() {
  const me = await requireApprovedUser();
  const info = getServerInfo();
  const beaconOrigin = await getRequestOrigin();
  const joinModel = buildJoinInstructionsModel(me.profile, info);

  // The install guide tracks whatever loadout is live, so the recommended
  // pack always matches the server build players are about to join.
  const activeId = getActiveLoadoutId(db);
  const loadout = activeId ? getServedLoadout(db, activeId) : null;
  const pack = loadout ? loadoutToClientPack(loadout) : null;
  const hasPack = isClientPackConfigured(pack);

  return (
    <AppChrome me={me} joinModel={joinModel}>
      <PageHeader
        eyebrow={
          <>
            <Package className="size-3.5" /> Client setup
          </>
        }
        title="Set up your client"
        description={
          hasPack
            ? "The mods that make this server better: packed for a one-click install, with a manual path for any launcher."
            : "No mods needed — connect with any client. Everything you need is below."
        }
      />

      {hasPack && pack ? (
        <ClientPackView
          pack={pack}
          address={info.address}
          downloadHref={`/i/${activeId}/download`}
          beaconOrigin={beaconOrigin}
          loadoutId={activeId ?? undefined}
          requiresLauncherHandoff={loadout ? !loadout.shared : false}
          launcherDownloadHref={launcherDownloadHref()}
        />
      ) : (
        <section id="manual" className="scroll-mt-24 flex flex-col gap-6">
          <SectionLabel index="01" label="Connect" />
          <div className="surface flex flex-col gap-5 p-6">
            <div className="flex items-center gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-block border border-border-strong bg-secondary/50 text-text-secondary">
                <Cable aria-hidden className="size-4" />
              </span>
              <h2 className="font-display text-lg text-foreground">
                Connect directly
              </h2>
            </div>
            <p className="text-sm leading-relaxed text-text-muted">
              The current server build runs vanilla — no client mods to install.
              Add the server in any launcher and hop on.
            </p>
            <JoinInstructions model={joinModel} />
          </div>
        </section>
      )}
    </AppChrome>
  );
}

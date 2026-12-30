import { randomUUID } from "node:crypto";
import { Puzzle, ShieldAlert } from "lucide-react";

import { requireAdmin } from "@/lib/auth-guards";
import { rpc } from "@/lib/rpc";
import { getServerInfo } from "@/lib/server-info";
import { PageHeader } from "@/components/app-chrome";
import { LoadoutDriftBanner } from "@/components/loadout-drift-banner";
import { ManagedSettings } from "@/components/managed-settings";
import { managedSection } from "@/lib/managed-section";
import { Card, CardContent } from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";

import { ModsHub } from "./mods-hub";
import type { ModsCatalog } from "./types";

export const dynamic = "force-dynamic";

export default async function ServerModsPage({
  searchParams,
}: {
  // `?loadout=<id>` deep-links the switcher to a loadout (the loadout editor's
  // "Manage mods" link uses it); otherwise the active loadout is selected.
  searchParams: Promise<{ loadout?: string | string[] }>;
}) {
  const me = await requireAdmin();
  const managed = managedSection("loadouts");
  const requestId = randomUUID();
  const sp = await searchParams;
  const wantLoadout = typeof sp.loadout === "string" ? sp.loadout : undefined;

  const [loadoutsResult, managedEnvResult] = await Promise.allSettled([
    rpc.call("loadouts.list", {}, { userId: me.session.user.id, requestId }),
    rpc.call("system.managedEnv", {}, { userId: me.session.user.id, requestId }),
  ]);

  const loadouts =
    loadoutsResult.status === "fulfilled" ? loadoutsResult.value : null;
  const managedEnv =
    managedEnvResult.status === "fulfilled" ? managedEnvResult.value : null;

  if (!loadouts || !managedEnv) {
    return (
      <section>
        <ModsHeader readOnly={!!managed} />
        <ManagedSettings managed={managed} subject="server mods or client packs">
          <Card>
            <CardContent className="py-8">
              <EmptyState
                icon={<ShieldAlert />}
                title="Couldn't reach admin-rpc"
                description="The mods hub needs admin-rpc to read your loadouts and resolve Modrinth metadata. Verify the service is healthy and reload."
              />
            </CardContent>
          </Card>
        </ManagedSettings>
      </section>
    );
  }

  const activeId = loadouts.activeLoadoutId;
  const known = (id: string | undefined) =>
    id && loadouts.loadouts.some((l) => l.id === id) ? id : undefined;
  const initialId =
    known(wantLoadout) ?? activeId ?? loadouts.loadouts[0]?.id ?? "";

  // Pre-load the initially-selected loadout's catalog (installed set + available
  // updates) so its tab paints with upgrades on first render; other loadouts
  // fetch on demand when selected. Best-effort — a Modrinth hiccup just drops
  // updates.
  let initialCatalog: ModsCatalog | null = null;
  if (initialId) {
    const catalogResult = await Promise.allSettled([
      rpc.call(
        "mods.getCatalog",
        { loadoutId: initialId },
        { userId: me.session.user.id, requestId },
      ),
    ]);
    if (catalogResult[0].status === "fulfilled") {
      initialCatalog = catalogResult[0].value;
    }
  }

  const shareBaseUrl = (process.env.PUBLIC_APP_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  const runningModsEnv =
    managedEnv.containerEnv.MODRINTH_PROJECTS ??
    managedEnv.overrides.MODRINTH_PROJECTS ??
    "";

  return (
    <section>
      <ModsHeader readOnly={!!managed} />

      <ManagedSettings managed={managed} subject="server mods or client packs">
        <LoadoutDriftBanner listed={loadouts} aspect="mods" readOnly={!!managed} />

        <ModsHub
          key={managed ? "view" : "edit"}
          readOnly={!!managed}
          caller={{ userId: me.session.user.id }}
          loadouts={loadouts.loadouts}
          activeLoadoutId={activeId}
          liveTarget={{
            mcVersion:
              managedEnv.containerEnv.VERSION ??
              managedEnv.overrides.VERSION ??
              getServerInfo().version,
            loaderId: managedEnv.activeLoaderId,
          }}
          runningModsEnv={runningModsEnv}
          containerAvailable={managedEnv.containerAvailable}
          shareBaseUrl={shareBaseUrl}
          initialLoadoutId={initialId}
          initialCatalog={initialCatalog}
        />
      </ManagedSettings>
    </section>
  );
}

function ModsHeader({ readOnly }: { readOnly: boolean }) {
  return (
    <PageHeader
      eyebrow={
        <>
          <Puzzle className="size-3.5" /> Server
        </>
      }
      title="Mods"
      description={
        readOnly
          ? "Choose a loadout to see its server mods, available updates and client pack."
          : "The home for every loadout's mods. Pick a loadout, curate its server mods and client pack, then save — applying reconciles the running server."
      }
    />
  );
}

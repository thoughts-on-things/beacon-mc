import { Globe2 } from "lucide-react";

import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import { PageHeader } from "@/components/app-chrome";
import { ManagedSettings } from "@/components/managed-settings";
import { managedSection } from "@/lib/managed-section";
import { LoadoutDriftBanner } from "@/components/loadout-drift-banner";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";

import { CreateWorldButton } from "./create-world-button";
import { WorldRow, type WorldRowModel } from "./world-row";

export const dynamic = "force-dynamic";

export default async function ServerWorldsPage() {
  const me = await requireAdmin();
  const managed = managedSection("loadouts");

  let activeName = "world";
  let dataDir: string | null = null;
  let rows: WorldRowModel[] = [];
  let loadError: string | null = null;
  const requestId = crypto.randomUUID();
  const [worldsResult, loadoutsResult, snapshotsResult] =
    await Promise.allSettled([
      rpc.call("worlds.list", {}, { userId: me.session.user.id, requestId }),
      rpc.call("loadouts.list", {}, { userId: me.session.user.id, requestId }),
      rpc.call("snapshot.list", {}, { userId: me.session.user.id, requestId }),
    ]);
  if (worldsResult.status === "fulfilled") {
    activeName = worldsResult.value.activeName;
    dataDir = worldsResult.value.dataDir;
    rows = worldsResult.value.worlds;
  } else {
    loadError =
      worldsResult.reason instanceof RpcError
        ? worldsResult.reason.message
        : String(worldsResult.reason);
  }
  const loadouts =
    loadoutsResult.status === "fulfilled" ? loadoutsResult.value : null;

  // Levels with a downloadable full snapshot (the active world can only be
  // exported from a consistent snapshot; a dormant on-disk world streams live).
  // Only count snapshots whose world bytes are actually retrievable — a
  // tar-engine snapshot whose archive went missing can't be streamed.
  const snapshotLevels = new Set<string>();
  if (snapshotsResult.status === "fulfilled") {
    for (const snap of snapshotsResult.value.snapshots) {
      const world = snap.manifest.world;
      if (snap.manifest.kind !== "full" || !world) continue;
      const retrievable =
        world.engine === "tar"
          ? snap.archivePresent
          : world.resticSnapshotId != null;
      if (retrievable) snapshotLevels.add(world.levelName);
    }
  }
  const isDownloadable = (row: WorldRowModel): boolean => {
    if (row.status !== "ondisk") return false; // staged: nothing on disk yet
    if (row.name !== activeName) return true; // dormant world: stream live
    return snapshotLevels.has(row.name); // active world: needs a full snapshot
  };

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Globe2 className="size-3.5" /> Server
          </>
        }
        title="Worlds"
        description={managed
          ? "Manage saved worlds and stage new ones. The active loadout determines which world runs."
          : "Manage the Minecraft worlds stored on this beacon. Switch the active world, stage a new one, archive or remove old ones. The active world swap snapshots first and recreates the container."}
        actions={<CreateWorldButton />}
      />

      {managed && !loadError ? (
        <div className="mb-4">
          <ManagedSettings managed={managed} subject="the active world">
            <LoadoutDriftBanner listed={loadouts} aspect="world" readOnly />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <h3 className="font-display font-semibold text-foreground">Active world</h3>
              <span className="font-mono text-sm wrap-anywhere text-text-secondary">{activeName}</span>
            </div>
          </ManagedSettings>
        </div>
      ) : (
        <LoadoutDriftBanner listed={loadouts} aspect="world" readOnly={!!managed} />
      )}

      {loadError ? (
        <Card>
          <CardHeader>
            <CardTitle>Couldn&apos;t load worlds</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-mono text-xs text-destructive">{loadError}</p>
          </CardContent>
        </Card>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Globe2 />}
          title="No worlds yet"
          description="The server hasn't generated a world yet."
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Globe2 className="size-4 text-text-faint" /> Library
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border/60">
              {rows.map((row) => (
                <WorldRow
                  key={row.name}
                  world={row}
                  canActivate={!managed}
                  activeName={activeName}
                  downloadable={isDownloadable(row)}
                />
              ))}
            </ul>
            {dataDir ? (
              <p className="mt-4 font-mono text-2xs text-text-faint">
                Storage path: {dataDir}/
              </p>
            ) : null}
          </CardContent>
        </Card>
      )}
    </section>
  );
}

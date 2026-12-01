import { AppChrome } from "@/components/app-chrome";
import { VantageMapShell } from "@/components/vantage-map-shell";
import type { MapStatus } from "@/components/map-status-banner";
import { db } from "@/db/client";
import { requireApprovedUser } from "@/lib/auth-guards";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { rpc, RpcError } from "@/lib/rpc";
import { getServerInfo } from "@/lib/server-info";
import { getVantageWorldForStatus } from "@/lib/vantage";
import { getMapConfig } from "@beacon/shared/map-config-service";

export const dynamic = "force-dynamic";

export default async function MapPage() {
  const me = await requireApprovedUser();
  const status = await loadMapStatus(me.session.user.id);
  const info = getServerInfo();
  const vantage = getVantageWorldForStatus(status);
  const mapConfig = getMapConfig(db);

  return (
    <AppChrome
      me={me}
      active="map"
      compact
      joinModel={buildJoinInstructionsModel(me.profile, info)}
    >
      <VantageMapShell
        worldName={vantage?.worldName ?? null}
        manifestUrl={vantage?.manifestUrl ?? null}
        rendered={vantage?.rendered ?? false}
        live={status.mode === "live"}
        mapStatus={status}
        defaultFlatView={mapConfig.defaultFlatView}
        ambientLight={mapConfig.ambientLight}
        defaultResolution={mapConfig.defaultResolution}
        livePlayers={mapConfig.mapLivePlayers}
        desktopClients={mapConfig.mapDesktopClients}
      />
    </AppChrome>
  );
}

async function loadMapStatus(actingUserId: string): Promise<MapStatus> {
  try {
    return await rpc.call(
      "map.status",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (error) {
    const message = error instanceof RpcError ? error.message : String(error);
    return {
      state: "disabled",
      mode: "scheduled",
      version: "",
      lastExitCode: null,
      mapIds: [],
      lastMessage: `Renderer status unavailable: ${message}`,
      updatedAt: Date.now(),
      renderProgress: null,
      lastRenderedAt: null,
      renderStartedAt: null,
      lastRenderDurationMs: null,
    };
  }
}

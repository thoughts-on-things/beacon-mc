import { Map as MapIcon } from "lucide-react";

import { SettingsSummary } from "@/components/settings-summary";
import { db } from "@/db/client";
import { getMapConfig } from "@beacon/shared/map-config-service";
import { PageHeader } from "@/components/app-chrome";
import { ManagedSettings } from "@/components/managed-settings";
import { managedSection } from "@/lib/managed-section";
import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import {
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";

import {
  MapSettingsPanel,
  type MapPanelConfig,
} from "./map-settings-card";

export const dynamic = "force-dynamic";

export default async function ServerMapPage() {
  const me = await requireAdmin();
  const managed = managedSection("map");
  const mapConfig = await loadMapConfig(me.session.user.id);

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <MapIcon className="size-3.5" /> Server
          </>
        }
        title="Map"
        description="Renderer engine and default viewer settings for the embedded live world map."
      />
      <ManagedSettings managed={managed} subject="map settings" layout="card">
        <CardHeader>
          <CardTitle className="inline-flex items-center gap-2">
            <MapIcon className="size-4 text-text-faint" /> Live map renderer
          </CardTitle>
          <CardDescription>
            {managed
              ? "These settings control how Vantage draws the map and what players see."
              : "Changing map settings restarts the renderer. Players stay connected."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {managed ? <MapSummary config={mapConfig} /> : <MapSettingsPanel current={mapConfig} />}
        </CardContent>
      </ManagedSettings>
    </section>
  );
}

async function loadMapConfig(
  actingUserId: string,
): Promise<MapPanelConfig> {
  try {
    return await rpc.call(
      "map.getConfig",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] map.getConfig failed:", msg);
    const saved = getMapConfig(db);
    return {
      ...saved,
      vantageVersion: saved.vantageVersion ?? "latest",
      vantageInstalledVersion: "",
      vantageCustomBinary: false,
    };
  }
}

function MapSummary({ config }: { config: MapPanelConfig }) {
  const live = config.mapMode === "live";
  return (
    <div className="space-y-4">
      <SettingsSummary values={{
        "Serving mode": live ? "Live" : "Scheduled",
        Dimensions: config.mapDimensions === "all" ? "All dimensions" : "Overworld only",
        "Live players": config.mapLivePlayers,
        "Desktop clients": config.mapDesktopClients && !live
          ? "Unavailable in scheduled mode"
          : config.mapDesktopClients,
        [live ? "Save cadence" : "Refresh interval"]: `${config.renderIntervalSeconds} seconds`,
        "Save before rendering": config.flushBeforeRender,
        "Vantage version": config.vantageCustomBinary ? "Custom binary" : config.vantageVersion,
        "Installed version": config.vantageInstalledVersion || "Unknown",
      }} />
      <details className="border-t border-border pt-3">
        <summary className="cursor-pointer text-sm font-medium text-text-secondary">
          Rendering and viewer settings
        </summary>
        <div className="mt-4">
          <SettingsSummary values={{
            ...(live && {
              "Scan interval": `${config.vantageScanIntervalSeconds} seconds`,
              "Background warm-up": config.vantagePrebake,
            }),
            "Memory budget": `${config.vantageMemoryMiB} MiB`,
            "Render threads": config.renderThreadCount,
            "Radius": config.vantageRadiusChunks ? `${config.vantageRadiusChunks} chunks` : "Whole world",
            "Tile size": `${config.vantageTileChunks} chunks`,
            "Light quality": config.vantageLightQuality,
            "Biome blend": config.vantageBiomeBlend,
            "Cave geometry": config.vantageCaveY === null ? "Full geometry" : `Cutoff at Y ${config.vantageCaveY}`,
            ...(config.mapDimensions === "all" && {
              "Nether roof cut": config.netherCeiling === null ? "Keep roof" : `Y ${config.netherCeiling}`,
            }),
            "Compression level": config.vantageGzipLevel,
            "Ambient light": config.ambientLight || "Match the dimension",
            "Flat view": config.defaultFlatView,
            "Resolution": `${config.defaultResolution}×`,
          }} />
        </div>
      </details>
    </div>
  );
}

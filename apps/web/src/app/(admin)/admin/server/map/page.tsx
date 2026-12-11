import { Map as MapIcon } from "lucide-react";

import { MAP_CONFIG_DEFAULTS } from "@beacon/shared/map-config-service";
import { PageHeader } from "@/components/app-chrome";
import { ManagedInGitNotice } from "@/components/managed-in-git-notice";
import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import {
  Card,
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
      <ManagedInGitNotice sections={["map"]} />

      <Card>
        <CardHeader>
          <CardTitle className="inline-flex items-center gap-2">
            <MapIcon className="size-4 text-text-faint" /> Live map renderer
          </CardTitle>
          <CardDescription>
            Tuning here restarts the renderer scheduler, not Minecraft. Players
            stay connected while map updates resume with the new settings.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <MapSettingsPanel current={mapConfig} />
        </CardContent>
      </Card>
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
    return {
      ...MAP_CONFIG_DEFAULTS,
      vantageVersion: "latest",
      vantageInstalledVersion: "",
      vantageCustomBinary: false,
    };
  }
}

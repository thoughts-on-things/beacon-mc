import { Gamepad2 } from "lucide-react";

import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import { PageHeader } from "@/components/app-chrome";
import { ManagedSettings } from "@/components/managed-settings";
import { managedSection } from "@/lib/managed-section";
import {
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import type { VerbOutput } from "@beacon/shared/rpc";

import { BedrockCrossplayPanel } from "./bedrock-crossplay-card";

export const dynamic = "force-dynamic";

// Bedrock crossplay (Geyser + Floodgate) is a live service folded into the
// active loadout, with its own console tab like Voice. The server component
// fetches the first-paint state; a failed read shows an empty state.
export default async function ServerBedrockPage() {
  const me = await requireAdmin();
  const managed = managedSection("loadouts");
  const bedrock = await loadBedrock(me.session.user.id);

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Gamepad2 className="size-3.5" /> Server
          </>
        }
        title="Bedrock"
        description={managed
          ? "Check crossplay status and connection details for Bedrock Edition players."
          : "Let Bedrock Edition players on phones, Windows and consoles join this Java server. One toggle installs Geyser and Floodgate and applies it."}
      />
      <ManagedSettings managed={managed} subject="Bedrock crossplay" layout="card">
        {bedrock ? (
          <>
            <CardHeader>
              <CardTitle className="inline-flex items-center gap-2">
                <Gamepad2 className="size-4 text-text-faint" aria-hidden />
                Bedrock crossplay
              </CardTitle>
              <CardDescription>
                Geyser translates the Bedrock protocol and Floodgate signs Bedrock
                players in with their Xbox account. Both run inside the server, so
                the map, chat and stats see Bedrock players like everyone else.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <BedrockCrossplayPanel bedrock={bedrock} readOnly={!!managed} />
            </CardContent>
          </>
        ) : (
          <CardContent className="py-8">
            <EmptyState
              icon={<Gamepad2 />}
              title="Bedrock status unavailable"
              description="Beacon couldn't read the crossplay state from the server. Make sure the Minecraft container is reachable, then refresh."
            />
          </CardContent>
        )}
      </ManagedSettings>
    </section>
  );
}

async function loadBedrock(
  actingUserId: string,
): Promise<VerbOutput<"bedrock.get"> | null> {
  try {
    return await rpc.call(
      "bedrock.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] bedrock.get failed:", msg);
    return null;
  }
}

import { Mic } from "lucide-react";

import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import { PageHeader } from "@/components/app-chrome";
import { ManagedInGitNotice } from "@/components/managed-in-git-notice";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import type { VerbOutput } from "@beacon/shared/rpc";

import { VoiceChatPanel } from "./voice-chat-card";

export const dynamic = "force-dynamic";

// Proximity voice (Simple Voice Chat) is a live service folded into the active
// loadout — its own console tab now, not a panel buried on Loadouts. The server
// component fetches the first-paint state; a failed read just shows an empty
// state rather than a broken page.
export default async function ServerVoicePage() {
  const me = await requireAdmin();
  const voice = await loadVoice(me.session.user.id);

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Mic className="size-3.5" /> Server
          </>
        }
        title="Voice"
        description="Positional, in-world voice via Simple Voice Chat. One toggle folds the server mod and the matching client mod into the active loadout, then applies it."
      />
      <ManagedInGitNotice sections={["loadouts"]} />

      {voice ? (
        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Mic className="size-4 text-text-faint" aria-hidden />
              Voice chat
            </CardTitle>
            <CardDescription>
              Beacon installs the server mod and folds the matching client mod
              into your players&apos; install — the launcher adds it
              automatically. Open the voice UDP port on the host, then tune the
              server config below.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <VoiceChatPanel
              voice={voice}
              operationInFlight={voice.operationInFlight}
            />
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon={<Mic />}
              title="Voice status unavailable"
              description="Beacon couldn't read the voice state from the server. Make sure the Minecraft container is reachable, then refresh."
            />
          </CardContent>
        </Card>
      )}
    </section>
  );
}

async function loadVoice(
  actingUserId: string,
): Promise<VerbOutput<"voice.get"> | null> {
  try {
    return await rpc.call(
      "voice.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] voice.get failed:", msg);
    return null;
  }
}

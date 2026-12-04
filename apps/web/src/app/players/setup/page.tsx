import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ShieldCheck } from "lucide-react";

import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { AppChrome, PageHeader } from "@/components/app-chrome";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { McIdentityPanel } from "@/components/mc-identity-panel";

export const dynamic = "force-dynamic";

// Standalone setup route for legacy rows that predate Minecraft login. New
// accounts get a Minecraft identity during /join or /claim.
export default async function PlayersSetupPage() {
  const me = await requireApprovedUser();
  if (me.profile.mcUsername) {
    redirect(`/players/${encodeURIComponent(me.profile.mcUsername.toLowerCase())}`);
  }
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);

  return (
    <AppChrome me={me} joinModel={joinModel}>
      <div className="mb-4">
        <Button asChild variant="ghost" size="sm">
          <Link href="/">
            <ArrowLeft />
            Back
          </Link>
        </Button>
      </div>

      <PageHeader
        eyebrow={
          <>
            <ShieldCheck className="size-3.5" /> Minecraft login
          </>
        }
        title="Minecraft login required"
        description="Open /join again, enter your invite code, and sign in with Minecraft."
      />

      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle>Player identity</CardTitle>
          <CardDescription>
            Beacon now links players through Minecraft login, not a typed name.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <McIdentityPanel
            mcUsername={me.profile.mcUsername}
            syncStatus={me.profile.mcSyncStatus}
            compact
          />
        </CardContent>
      </Card>
    </AppChrome>
  );
}

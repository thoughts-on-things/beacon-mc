import { BookOpenText } from "lucide-react";

import { requireApprovedUser } from "@/lib/auth-guards";
import { getChroniclePageData } from "@/lib/chronicle";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { AppChrome, PageHeader } from "@/components/app-chrome";
import { WorldChronicle } from "@/components/world-chronicle";
import { ChronicleViewNav } from "@/components/chronicle-view-nav";

export const dynamic = "force-dynamic";

export default async function ChroniclePage() {
  const me = await requireApprovedUser();
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);
  const data = getChroniclePageData();

  return (
    <AppChrome me={me} active="chronicle" joinModel={joinModel}>
      <PageHeader
        eyebrow={<><BookOpenText className="size-3.5" /> Chronicle</>}
        title="The story of our world"
        description="A weekly record, written automatically from the moments your players create together."
      />
      <div className="space-y-5">
        <ChronicleViewNav active="week" />
        <WorldChronicle data={data} />
      </div>
    </AppChrome>
  );
}

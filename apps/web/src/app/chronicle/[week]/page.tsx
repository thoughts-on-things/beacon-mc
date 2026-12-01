import { notFound } from "next/navigation";
import { BookOpenText } from "lucide-react";
import { startOfUtcWeek } from "@beacon/shared/summary-service";

import { requireApprovedUser } from "@/lib/auth-guards";
import { getChroniclePageData } from "@/lib/chronicle";
import { chronicleWeekExists } from "@/lib/summary";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { AppChrome, PageHeader } from "@/components/app-chrome";
import { WorldChronicle } from "@/components/world-chronicle";
import { ChronicleViewNav } from "@/components/chronicle-view-nav";

export const dynamic = "force-dynamic";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ChronicleArchivePage({
  params,
}: {
  params: Promise<{ week: string }>;
}) {
  const { week } = await params;
  if (!DATE_RE.test(week) || startOfUtcWeek(week) !== week) notFound();
  const me = await requireApprovedUser();
  if (!chronicleWeekExists(week)) notFound();
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);
  const data = getChroniclePageData(week);

  return (
    <AppChrome me={me} active="chronicle" joinModel={joinModel}>
      <PageHeader
        eyebrow={<><BookOpenText className="size-3.5" /> Chronicle archive</>}
        title={`Week of ${formatDate(week)}`}
        description="An edition preserved from the world's history."
      />
      <div className="space-y-5">
        <ChronicleViewNav active="week" />
        <WorldChronicle data={data} />
      </div>
    </AppChrome>
  );
}

function formatDate(date: string): string {
  return new Date(`${date}T00:00:00.000Z`).toLocaleDateString(undefined, {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

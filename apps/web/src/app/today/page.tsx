import { CalendarDays } from "lucide-react";

import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { getActivityPage } from "@/lib/activity";
import {
  getDailySummaryBundle,
  listSummaryDates,
  todayUtcDate,
} from "@/lib/summary";
import { AppChrome, PageHeader } from "@/components/app-chrome";
import { DailySummaryView } from "@/components/daily-summary";
import { TodayActivity } from "@/components/today-activity";
import { ChronicleViewNav } from "@/components/chronicle-view-nav";

export const dynamic = "force-dynamic";

export default async function TodayPage() {
  const me = await requireApprovedUser();
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);

  const activityPage = getActivityPage({});

  const archive = listSummaryDates({ limit: 14 });
  const latestDate = archive[0] ?? null;
  // The recap section resolves to the most recent compiled day. The
  // scheduler runs at 00:05 UTC for yesterday, so the "latest" row is
  // usually yesterday's until activity is generated.
  const targetDate = latestDate ?? todayUtcDate();
  const bundle = getDailySummaryBundle(targetDate);

  return (
    <AppChrome me={me} active="today" joinModel={joinModel}>
      <PageHeader
        eyebrow={
          <>
            <CalendarDays className="size-3.5" /> Chronicle · Live today
          </>
        }
        title="Today on the server"
        description="A live stream of everything happening in the world, plus the daily recap compiled shortly after midnight UTC."
      />
      <div className="space-y-5">
        <ChronicleViewNav active="live" />
        <TodayActivity initialPage={activityPage} />
        <DailySummaryView
          bundle={bundle}
          archive={archive}
          latestDate={latestDate}
        />
      </div>
    </AppChrome>
  );
}

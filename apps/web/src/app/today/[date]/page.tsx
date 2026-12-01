import { notFound } from "next/navigation";
import { CalendarDays } from "lucide-react";

import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import {
  getDailySummaryBundle,
  listSummaryDates,
} from "@/lib/summary";
import { AppChrome, PageHeader } from "@/components/app-chrome";
import { DailySummaryView } from "@/components/daily-summary";

export const dynamic = "force-dynamic";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

type Props = { params: Promise<{ date: string }> };

export default async function ArchivedTodayPage({ params }: Props) {
  const { date } = await params;
  if (!DATE_REGEX.test(date)) notFound();

  const me = await requireApprovedUser();
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);

  const bundle = getDailySummaryBundle(date);
  const archive = listSummaryDates({ limit: 30 });
  const latestDate = archive[0] ?? null;

  // If the date has no rows AND isn't in the archive, treat as 404 so
  // bookmarks to dates the server never knew about don't render a
  // ghost empty state forever.
  if (!bundle.world && bundle.players.length === 0 && !archive.includes(date)) {
    notFound();
  }

  return (
    <AppChrome me={me} active="today" joinModel={joinModel}>
      <PageHeader
        eyebrow={
          <>
            <CalendarDays className="size-3.5" /> Archive
          </>
        }
        title={formatHeaderDate(date)}
        description="A snapshot of the world and every active player on this day."
      />
      <DailySummaryView
        bundle={bundle}
        archive={archive}
        latestDate={latestDate}
      />
    </AppChrome>
  );
}

function formatHeaderDate(date: string): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  return d.toLocaleDateString(undefined, {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

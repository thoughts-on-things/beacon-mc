import { CalendarClock, Megaphone } from "lucide-react";
import { frequencyLabel, isSubDailyFrequency } from "@beacon/shared/backup-policy-service";
import { CardContent, CardHeader, CardTitle } from "@thoughts-on-things/beacon-ui";
import { ManagedSettings } from "@/components/managed-settings";
import { managedSection } from "@/lib/managed-section";
import { SettingsSummary } from "@/components/settings-summary";
import { formatUtc, retentionSummary } from "../format";
import { requireAdmin } from "@/lib/auth-guards";

import { ScheduleCard } from "../schedule-card";
import { AnnounceCard } from "../announce-card";
import { loadAnnounce, loadEngine, loadRemotes, loadSchedule } from "../loaders";

export const dynamic = "force-dynamic";

// The Schedule tab — when snapshots run (local cadence + decoupled offsite copy)
// and what players are told when they do.
export default async function SnapshotsSchedulePage() {
  const me = await requireAdmin();

  const [scheduleState, announce, engine, remotes] = await Promise.all([
    loadSchedule(me.session.user.id),
    loadAnnounce(me.session.user.id),
    loadEngine(me.session.user.id),
    loadRemotes(me.session.user.id),
  ]);

  const managed = managedSection("backups");
  if (managed) {
    const { schedule, nextRunAt, lastRunAt, lastStatus, offsiteNextRunAt } = scheduleState;
    const day = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    return (
      <ManagedSettings managed={managed} subject="the snapshot schedule or announcements" layout="card">
        <section>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <CalendarClock className="size-4 text-text-faint" aria-hidden /> Scheduled snapshots
            </CardTitle>
          </CardHeader>
          <CardContent>
            <SettingsSummary values={{
              "Automatic snapshots": schedule.enabled,
              Frequency: frequencyLabel(schedule.frequency),
              ...(schedule.frequency === "weekly" && { Day: day[schedule.dayOfWeek] }),
              ...(!isSubDailyFrequency(schedule.frequency) && {
                Time: `${String(schedule.hourUtc).padStart(2, "0")}:00 UTC`,
              }),
              ...(schedule.enabled && nextRunAt && { "Next run": formatUtc(nextRunAt) }),
              ...(lastRunAt && { "Last run": [formatUtc(lastRunAt), lastStatus].filter(Boolean).join(" · ") }),
              Retention: retentionSummary(schedule),
              "Offsite copies": schedule.offsiteEnabled ? frequencyLabel(schedule.offsiteFrequency) : false,
              ...(schedule.offsiteEnabled && offsiteNextRunAt && { "Next copy": formatUtc(offsiteNextRunAt) }),
            }} />
            {schedule.enabled && engine?.engine === "tar" && isSubDailyFrequency(schedule.frequency) ? (
              <p className="mt-3 text-sm text-warning">
                Each run creates a full archive. Frequent snapshots can fill your disk quickly.
              </p>
            ) : null}
          </CardContent>
        </section>
        <section className="border-t border-info/25">
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Megaphone className="size-4 text-text-faint" aria-hidden /> Announcements
            </CardTitle>
          </CardHeader>
          <CardContent>
            <SettingsSummary values={{
              "Announce snapshots in-game": announce.enabled,
              "Start message": announce.startMessage,
              "Finish message": announce.finishMessage,
            }} />
          </CardContent>
        </section>
      </ManagedSettings>
    );
  }

  return (
    <div className="space-y-6">
      <ScheduleCard
        state={scheduleState}
        engine={engine}
        remoteCount={remotes.length}
      />
      <AnnounceCard announce={announce} />
    </div>
  );
}

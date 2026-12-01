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

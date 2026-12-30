import { Archive, BookMarked, CloudDownload } from "lucide-react";

import { managedSection } from "@/components/managed-in-git-notice";
import { requireAdmin } from "@/lib/auth-guards";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";

import { SnapshotRow } from "./snapshot-row";
import { SnapshotsOverview } from "./snapshots-overview";
import { SnapshotsOnboarding } from "./snapshots-onboarding";
import { RecoverFromRemoteDialog } from "./recover-dialog";
import { formatDayHeading, utcDayKey } from "./format";
import {
  loadDiskUsage,
  loadRemotes,
  loadSchedule,
  loadSnapshots,
  type SnapshotListing,
} from "./loaders";

export const dynamic = "force-dynamic";

// The library tab — the restore points you actually come here for. Header +
// "Snapshot now" actions live in the section layout; schedule and storage
// config live on their own tabs.
export default async function SnapshotsLibraryPage() {
  const me = await requireAdmin();

  const [snapshotData, remotes, scheduleState, disk] = await Promise.all([
    loadSnapshots(me.session.user.id),
    loadRemotes(me.session.user.id),
    loadSchedule(me.session.user.id),
    loadDiskUsage(me.session.user.id),
  ]);

  const enabledRemoteIds = remotes.filter((r) => r.enabled).map((r) => r.id);
  const groups = groupByDay(snapshotData.snapshots);

  return (
    <>
      {/* First-run setup checklist: self-hides once snapshots + an offsite copy
          are set up (or the admin dismisses it). */}
      <SnapshotsOnboarding
        scheduleManaged={!!managedSection("backups")}
        scheduleEnabled={scheduleState.schedule.enabled}
        hasRemotes={remotes.length > 0}
      />

      {/* Current-state anchor */}
      <SnapshotsOverview
        snapshots={snapshotData.snapshots}
        disk={disk}
        schedule={scheduleState}
        remotes={remotes}
      />

      {/* Snapshot library — local restore points, grouped by day. Recovery from
          an offsite bucket lives on the Storage tab; the empty state surfaces it
          too, since a fresh host has nothing local to restore from yet. */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="inline-flex items-center gap-2">
            <BookMarked className="size-4 text-text-faint" /> Snapshot library
          </CardTitle>
          <CardDescription>
            {snapshotData.dir
              ? `Stored in ${snapshotData.dir}, newest first.`
              : "Snapshot directory is not configured on the server."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {snapshotData.error ? (
            <p
              role="alert"
              className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
            >
              {snapshotData.error}
            </p>
          ) : snapshotData.snapshots.length === 0 ? (
            <EmptyState
              icon={<Archive />}
              title="No snapshots yet"
              description="Take your first snapshot with the buttons above — or restore one from an offsite bucket onto this host."
              actions={
                <RecoverFromRemoteDialog remotes={remotes}>
                  <Button variant="secondary" size="sm">
                    <CloudDownload /> Restore from remote
                  </Button>
                </RecoverFromRemoteDialog>
              }
            />
          ) : (
            <div className="space-y-5">
              {groups.map((group) => (
                <div key={group.key}>
                  <h3 className="mb-1.5 font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-text-faint">
                    {formatDayHeading(group.at)}
                    <span className="ml-2 font-mono text-text-faint/70">
                      {group.items.length}
                    </span>
                  </h3>
                  <ul className="divide-y divide-border/60">
                    {group.items.map((s) => (
                      <SnapshotRow
                        key={s.manifest.id}
                        snapshot={s}
                        enabledRemoteIds={enabledRemoteIds}
                      />
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

// Buckets snapshots (already newest-first) into UTC calendar days, preserving
// order. Each group carries the newest timestamp in it for the heading.
function groupByDay(
  snapshots: SnapshotListing[],
): Array<{ key: string; at: number; items: SnapshotListing[] }> {
  const groups: Array<{ key: string; at: number; items: SnapshotListing[] }> =
    [];
  let current: { key: string; at: number; items: SnapshotListing[] } | null =
    null;
  for (const s of snapshots) {
    const key = utcDayKey(s.manifest.createdAt);
    if (!current || current.key !== key) {
      current = { key, at: s.manifest.createdAt, items: [] };
      groups.push(current);
    }
    current.items.push(s);
  }
  return groups;
}

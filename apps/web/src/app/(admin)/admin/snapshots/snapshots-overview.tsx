import * as React from "react";
import {
  CalendarClock,
  DatabaseBackup,
  HardDrive,
  History,
} from "lucide-react";

import type { RedactedRemote } from "@beacon/shared/backup-remotes-service";
import { frequencyLabel } from "@beacon/shared/backup-policy-service";
import type { VerbOutput } from "@beacon/shared/rpc";
import { cn } from "@thoughts-on-things/beacon-ui";
import type { ScheduleState } from "@/lib/actions/snapshot-schedule";
import { formatBytes, formatRelative, formatUtc } from "./format";

type SnapshotListing = VerbOutput<"snapshot.list">["snapshots"][number];
type DiskUsage = VerbOutput<"system.diskUsage">;

// The "current state" anchor: a single bevelled hairline strip (same pattern as
// the home / admin KPI strips) summarizing what's protected, how much space it
// costs, where it lives, and when the next one runs. Without this, the page is
// a list with no sense of health or cost — the redesign's headline gap.
export function SnapshotsOverview({
  snapshots,
  disk,
  schedule,
  remotes,
}: {
  snapshots: SnapshotListing[];
  disk: DiskUsage | null;
  schedule: ScheduleState;
  remotes: RedactedRemote[];
}) {
  const fullSnaps = snapshots.filter((s) => s.manifest.world !== null);
  const latest = snapshots[0]?.manifest.createdAt ?? null;
  const protectedBytes = fullSnaps.reduce(
    (sum, s) => sum + (s.archiveBytes || s.manifest.world?.sizeBytes || 0),
    0,
  );
  const usesRestic = fullSnaps.some((s) => s.manifest.world?.engine === "restic");

  const localBytes = disk?.backups.available ? disk.backups.sizeBytes : null;
  const enabledRemotes = remotes.filter((r) => r.enabled);

  // Dedup savings: logical protected bytes vs. what's actually on disk. Only
  // meaningful (and honest) once restic is the engine and the repo has grown.
  const dedupRatio =
    usesRestic && localBytes && localBytes > 0 && protectedBytes > localBytes
      ? protectedBytes / localBytes
      : null;

  const sched = schedule.schedule;
  const nextRun = sched.enabled ? schedule.nextRunAt : null;
  const offsiteOn =
    sched.enabled && sched.offsiteEnabled && enabledRemotes.length > 0;

  // One tile carries the whole automatic story: cadence headline + next run +
  // where copies land, so the at-a-glance strip answers "am I covered?".
  const scheduleHint = !sched.enabled
    ? "Automatic snapshots are disabled"
    : [
        nextRun ? `Next ${formatRelative(nextRun)}` : null,
        offsiteOn
          ? `offsite ${frequencyLabel(sched.offsiteFrequency).toLowerCase()}`
          : enabledRemotes.length > 0
            ? `${enabledRemotes.length} remote${
                enabledRemotes.length === 1 ? "" : "s"
              }, offsite off`
            : "local only",
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <section
      className={cn(
        "animate-fade-in relative overflow-hidden rounded-block border border-border-strong bg-border-strong shadow-(--shadow-block-md)",
        "before:pointer-events-none before:absolute before:inset-0 before:z-10 before:rounded-block before:shadow-(--shadow-bevel)",
      )}
    >
      <div className="grid grid-cols-1 gap-px sm:grid-cols-2 xl:grid-cols-4">
        <Tile
          icon={<History />}
          label="Last snapshot"
          value={latest ? formatRelative(latest) : "Never"}
          hint={
            latest
              ? formatUtc(latest)
              : "Take your first snapshot to get protected"
          }
          tone={latest ? undefined : "warning"}
        />
        <Tile
          icon={<DatabaseBackup />}
          label="Protected"
          value={
            <span className="font-mono">
              {snapshots.length}
              <span className="text-text-faint">
                {" "}
                {snapshots.length === 1 ? "snapshot" : "snapshots"}
              </span>
            </span>
          }
          hint={
            fullSnaps.length > 0
              ? `${fullSnaps.length} with world · ${formatBytes(protectedBytes)} of world data`
              : "Config-only so far"
          }
        />
        <Tile
          icon={<HardDrive />}
          label="On disk"
          value={localBytes != null ? formatBytes(localBytes) : "Unknown"}
          hint={
            dedupRatio
              ? `${dedupRatio.toFixed(1)}× smaller than full copies (deduplicated)`
              : usesRestic
                ? "Deduplicated repository"
                : disk?.backups.fileCount != null
                  ? `${disk.backups.fileCount} files in the backups dir`
                  : "Local backups directory"
          }
        />
        <Tile
          icon={<CalendarClock />}
          label="Schedule"
          value={sched.enabled ? frequencyLabel(sched.frequency) : "Off"}
          hint={scheduleHint}
          tone={sched.enabled ? undefined : "warning"}
        />
      </div>
    </section>
  );
}

function Tile({
  icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "warning";
}) {
  return (
    <div className="flex h-full items-start gap-3 bg-card px-4 py-3.5">
      <span
        aria-hidden
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-block border shadow-(--shadow-block-sm) [&_svg]:size-4",
          tone === "warning"
            ? "border-warning/45 bg-warning/12 text-warning"
            : "border-border-strong bg-muted/40 text-text-muted",
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "truncate font-pixel text-2xs font-semibold uppercase tracking-[0.16em]",
            tone === "warning" ? "text-warning" : "text-text-faint",
          )}
        >
          {label}
        </div>
        <div className="mt-1 font-display text-xl leading-none text-foreground">
          {value}
        </div>
        {hint ? (
          <p className="mt-1.5 line-clamp-2 text-xs text-text-muted" title={hint}>
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  );
}

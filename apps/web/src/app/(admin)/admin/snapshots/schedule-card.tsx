"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  Check,
  CloudUpload,
  Gauge,
  Loader2,
  Sparkles,
} from "lucide-react";

import {
  frequencyLabel,
  isSubDailyFrequency,
  snapshotsPerDay,
  type BackupFrequency,
  type BackupSchedule,
} from "@beacon/shared/backup-policy-service";
import { saveSchedule, type ScheduleState } from "@/lib/actions/snapshot-schedule";
import type { EngineConfig } from "@/lib/actions/snapshot-engine";
import { Badge, cn } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";

export type { ScheduleState };

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const SAVE_DEBOUNCE_MS = 600;

// The cadence pills, fastest → slowest. Restic makes the sub-daily ones cheap
// (only the delta is stored). Short labels for the pills; the live readout
// spells the cadence out in full.
const CADENCES: { value: BackupFrequency; label: string }[] = [
  { value: "15m", label: "15 min" },
  { value: "30m", label: "30 min" },
  { value: "hourly", label: "Hourly" },
  { value: "6h", label: "6 hours" },
  { value: "12h", label: "12 hours" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
];

// Offsite copy is for periodic restore points, so we only offer hourly+ — a
// 15-minute offsite cadence would defeat the point of decoupling.
const OFFSITE_CADENCES: { value: BackupFrequency; label: string }[] = [
  { value: "hourly", label: "Hourly" },
  { value: "6h", label: "Every 6 hours" },
  { value: "12h", label: "Every 12 hours" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
];

// Clamp a retention input to the schema's accepted range (0..365 integers).
function clampRetention(raw: string): number {
  return Math.max(0, Math.min(365, Math.floor(Number(raw) || 0)));
}

type SaveStatus = "idle" | "saving" | "saved" | "error";

function formatUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

// "≈ 96 snapshots/day" etc. — the headline that makes a fast cadence legible.
function cadenceVolume(freq: BackupFrequency): string {
  if (freq === "weekly") return "≈ 1 snapshot per week";
  if (freq === "daily") return "≈ 1 snapshot per day";
  return `≈ ${Math.round(snapshotsPerDay(freq))} snapshots per day`;
}

// Plain-language read of the retention policy so 96-snapshots-a-day stays
// understandable. Mirrors the keep-last + GFS tiers.
function retentionSummary(s: BackupSchedule): string {
  const parts: string[] = [];
  if (s.retentionLimit > 0) parts.push(`the newest ${s.retentionLimit}`);
  if (s.keepHourly > 0) parts.push(`${s.keepHourly} hourly`);
  if (s.keepDaily > 0) parts.push(`${s.keepDaily} daily`);
  if (s.keepWeekly > 0) parts.push(`${s.keepWeekly} weekly`);
  if (s.keepMonthly > 0) parts.push(`${s.keepMonthly} monthly`);
  if (parts.length === 0) return "Keeps every snapshot — nothing is pruned.";
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Keeps ${list}; older snapshots are pruned after each run.`;
}

// Sensible retention for a cadence, applied by the "Use recommended" hint. Fast
// cadences lean on the hourly tier; slower ones thin straight to daily/weekly.
function recommendedRetention(
  freq: BackupFrequency,
): Pick<
  BackupSchedule,
  "retentionLimit" | "keepHourly" | "keepDaily" | "keepWeekly" | "keepMonthly"
> {
  if (isSubDailyFrequency(freq)) {
    return {
      retentionLimit: 12,
      keepHourly: 24,
      keepDaily: 7,
      keepWeekly: 4,
      keepMonthly: 6,
    };
  }
  if (freq === "weekly") {
    return {
      retentionLimit: 8,
      keepHourly: 0,
      keepDaily: 0,
      keepWeekly: 8,
      keepMonthly: 6,
    };
  }
  return {
    retentionLimit: 7,
    keepHourly: 0,
    keepDaily: 0,
    keepWeekly: 4,
    keepMonthly: 6,
  };
}

// Auto-saving schedule editor: every field change is persisted after a short
// debounce — there is no explicit save step.
export function ScheduleCard({
  state,
  engine,
  remoteCount,
}: {
  state: ScheduleState;
  engine: EngineConfig | null;
  remoteCount: number;
}) {
  const [schedule, setSchedule] = React.useState<BackupSchedule>(
    state.schedule,
  );
  const [meta, setMeta] = React.useState({
    lastRunAt: state.lastRunAt,
    lastStatus: state.lastStatus,
    nextRunAt: state.nextRunAt,
    offsiteNextRunAt: state.offsiteNextRunAt,
    offsiteLastRunAt: state.offsiteLastRunAt,
  });
  const [status, setStatus] = React.useState<SaveStatus>("idle");
  const [error, setError] = React.useState<string | null>(null);
  const firstRender = React.useRef(true);

  // Debounced persist: coalesces rapid edits (typing a retention count) into
  // one save and keeps the next-run readouts in sync afterwards.
  React.useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setStatus("saving");
    const timer = setTimeout(() => {
      void (async () => {
        const res = await saveSchedule(schedule);
        if (res.ok) {
          setMeta({
            lastRunAt: res.state.lastRunAt,
            lastStatus: res.state.lastStatus,
            nextRunAt: res.state.nextRunAt,
            offsiteNextRunAt: res.state.offsiteNextRunAt,
            offsiteLastRunAt: res.state.offsiteLastRunAt,
          });
          setStatus("saved");
          setError(null);
        } else {
          setStatus("error");
          setError(res.error);
        }
      })();
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [schedule]);

  const update = (patch: Partial<BackupSchedule>) =>
    setSchedule((s) => ({ ...s, ...patch }));

  const subDaily = isSubDailyFrequency(schedule.frequency);
  const tarWarning = engine?.engine === "tar" && subDaily;
  const recommended = recommendedRetention(schedule.frequency);
  const matchesRecommended =
    schedule.retentionLimit === recommended.retentionLimit &&
    schedule.keepHourly === recommended.keepHourly &&
    schedule.keepDaily === recommended.keepDaily &&
    schedule.keepWeekly === recommended.keepWeekly &&
    schedule.keepMonthly === recommended.keepMonthly;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <CalendarClock className="size-4 text-text-faint" /> Scheduled
          snapshots
        </CardTitle>
        <CardDescription>
          Snapshots run automatically on the cadence you pick. With the restic
          engine each one stores only what changed, so even every-15-minutes is
          cheap. Changes save as you make them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
          <div>
            <p className="text-sm font-medium text-text-secondary">
              Automatic snapshots
            </p>
            <p className="text-xs text-text-faint">
              When off, snapshots only run when you trigger them.
            </p>
          </div>
          <Switch
            checked={schedule.enabled}
            onCheckedChange={(v) => update({ enabled: v })}
          />
        </div>

        {schedule.enabled ? (
          <div className="space-y-4">
            {/* Cadence picker */}
            <div>
              <p className="mb-1.5 font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-text-faint">
                Cadence
              </p>
              <div className="flex flex-wrap gap-1.5">
                {CADENCES.map(({ value, label }) => {
                  const active = schedule.frequency === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => update({ frequency: value })}
                      className={cn(
                        "rounded-block border px-3 py-1.5 text-sm font-medium",
                        "transition-colors duration-(--duration-fast)",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                        active
                          ? "border-primary/60 bg-primary/10 text-foreground shadow-(--shadow-block-sm)"
                          : "border-border/60 bg-muted/20 text-text-muted hover:border-border-strong hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 inline-flex flex-wrap items-center gap-1.5 text-xs text-text-faint">
                <Gauge className="size-3.5" />
                <span className="text-text-secondary">
                  {cadenceVolume(schedule.frequency)}
                </span>
                {meta.nextRunAt ? (
                  <>
                    <span aria-hidden>·</span> next at{" "}
                    <span className="font-mono">
                      {formatUtc(meta.nextRunAt)}
                    </span>
                  </>
                ) : null}
              </p>
            </div>

            {/* Anchor controls — only meaningful for daily / weekly. */}
            {!subDaily ? (
              <div className="grid grid-cols-2 gap-3">
                {schedule.frequency === "weekly" ? (
                  <Field label="Day of week" htmlFor="sched-day">
                    <NativeSelect
                      id="sched-day"
                      value={String(schedule.dayOfWeek)}
                      onChange={(e) =>
                        update({ dayOfWeek: Number(e.target.value) })
                      }
                    >
                      {DAYS.map((d, i) => (
                        <option key={d} value={i}>
                          {d}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                ) : null}
                <Field
                  label="Time"
                  htmlFor="sched-hour"
                  hint="Runs on the hour, UTC."
                >
                  <NativeSelect
                    id="sched-hour"
                    value={String(schedule.hourUtc)}
                    onChange={(e) => update({ hourUtc: Number(e.target.value) })}
                  >
                    {HOURS.map((h) => (
                      <option key={h} value={h}>
                        {String(h).padStart(2, "0")}:00 UTC
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </div>
            ) : null}

            {/* Tar-engine warning: a full archive per snapshot at sub-daily
                cadence will fill the disk fast. Allowed, but nudge to restic. */}
            {tarWarning ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-block border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs text-text-secondary"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                <p>
                  The <span className="font-medium">tar</span> engine writes a
                  full archive every snapshot — at this cadence that will use a
                  lot of disk. Switch to the deduplicated restic engine in{" "}
                  <Link
                    href="/admin/snapshots/storage"
                    className="font-medium text-foreground underline underline-offset-2"
                  >
                    Storage
                  </Link>{" "}
                  to make frequent snapshots cheap.
                </p>
              </div>
            ) : null}

            {/* Offsite copy — decoupled, slower clock. Only when a remote
                exists. */}
            {remoteCount > 0 ? (
              <div className="rounded-block border border-border/60 bg-muted/20 px-3 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="inline-flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                      <CloudUpload className="size-4 text-text-faint" /> Copy
                      offsite
                    </p>
                    <p className="mt-0.5 text-xs text-text-faint">
                      Mirror the latest restore point to your remotes on a
                      slower clock — so a fast local cadence doesn&apos;t hammer
                      S3.
                    </p>
                  </div>
                  <Switch
                    checked={schedule.offsiteEnabled}
                    onCheckedChange={(v) => update({ offsiteEnabled: v })}
                  />
                </div>
                {schedule.offsiteEnabled ? (
                  <div className="mt-3 space-y-2">
                    <Field label="Offsite cadence" htmlFor="offsite-frequency">
                      <NativeSelect
                        id="offsite-frequency"
                        value={schedule.offsiteFrequency}
                        onChange={(e) =>
                          update({
                            offsiteFrequency: e.target
                              .value as BackupFrequency,
                          })
                        }
                      >
                        {OFFSITE_CADENCES.map(({ value, label }) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                    <p className="text-xs text-text-faint">
                      Also prunes the remote to the retention below, so an
                      offsite bucket stays as lean as the local repo.
                      {meta.offsiteNextRunAt ? (
                        <>
                          {" "}
                          Next copy:{" "}
                          <span className="font-mono">
                            {formatUtc(meta.offsiteNextRunAt)}
                          </span>
                          .
                        </>
                      ) : null}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Retention */}
            <div className="rounded-block border border-border/60 bg-muted/20 px-3 py-3">
              <div className="flex items-center justify-between gap-2">
                <p className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
                  Retention
                </p>
                {!matchesRecommended ? (
                  <button
                    type="button"
                    onClick={() => update(recommended)}
                    className="inline-flex items-center gap-1 text-2xs font-medium text-primary hover:underline"
                  >
                    <Sparkles className="size-3" /> Use recommended
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-2xs text-text-faint">
                    <Check className="size-3" /> Recommended
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-text-secondary">
                {retentionSummary(schedule)}
              </p>

              <div className="mt-3">
                <Field
                  label="Keep the last N snapshots"
                  htmlFor="sched-retention"
                  hint="The newest-N safety net. 0 keeps every snapshot."
                >
                  <Input
                    id="sched-retention"
                    type="number"
                    min={0}
                    max={365}
                    value={schedule.retentionLimit}
                    onChange={(e) =>
                      update({ retentionLimit: clampRetention(e.target.value) })
                    }
                    className="max-w-[8rem]"
                  />
                </Field>
              </div>

              {/* Grandfather-father-son tiers. With deduplication, keeping a day
                  of hourlies + a year of monthlies costs a fraction of N full
                  copies. Each tier keeps that many recent snapshots of its
                  cadence on top of keep-last. 0 = tier off. */}
              <p className="mt-3 text-2xs uppercase tracking-[0.16em] text-text-faint">
                Long-term tiers
              </p>
              <div className="mt-1.5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Hourly" htmlFor="keep-hourly">
                  <Input
                    id="keep-hourly"
                    type="number"
                    min={0}
                    max={365}
                    value={schedule.keepHourly}
                    onChange={(e) =>
                      update({ keepHourly: clampRetention(e.target.value) })
                    }
                  />
                </Field>
                <Field label="Daily" htmlFor="keep-daily">
                  <Input
                    id="keep-daily"
                    type="number"
                    min={0}
                    max={365}
                    value={schedule.keepDaily}
                    onChange={(e) =>
                      update({ keepDaily: clampRetention(e.target.value) })
                    }
                  />
                </Field>
                <Field label="Weekly" htmlFor="keep-weekly">
                  <Input
                    id="keep-weekly"
                    type="number"
                    min={0}
                    max={365}
                    value={schedule.keepWeekly}
                    onChange={(e) =>
                      update({ keepWeekly: clampRetention(e.target.value) })
                    }
                  />
                </Field>
                <Field label="Monthly" htmlFor="keep-monthly">
                  <Input
                    id="keep-monthly"
                    type="number"
                    min={0}
                    max={365}
                    value={schedule.keepMonthly}
                    onChange={(e) =>
                      update({ keepMonthly: clampRetention(e.target.value) })
                    }
                  />
                </Field>
              </div>
            </div>

            {meta.lastRunAt ? (
              <div className="rounded-block border border-border/60 bg-muted/20 px-3 py-2 text-xs text-text-faint">
                <span className="text-text-secondary">Last automatic run:</span>{" "}
                <span className="font-mono">{formatUtc(meta.lastRunAt)}</span>
                {meta.lastStatus ? `: ${meta.lastStatus}` : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={schedule.enabled ? "success" : "muted"} size="sm">
              {schedule.enabled
                ? frequencyLabel(schedule.frequency)
                : "Not scheduled"}
            </Badge>
            {schedule.enabled && schedule.offsiteEnabled && remoteCount > 0 ? (
              <Badge tone="diamond" size="sm">
                Offsite{" "}
                {frequencyLabel(schedule.offsiteFrequency).toLowerCase()}
              </Badge>
            ) : null}
          </div>
          <SaveStatus status={status} error={error} />
        </div>
      </CardContent>
    </Card>
  );
}

function SaveStatus({
  status,
  error,
}: {
  status: SaveStatus;
  error: string | null;
}) {
  if (status === "saving") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-text-faint">
        <Loader2 className="size-3.5 animate-(--animate-block-spin)" />
        Saving…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-success">
        <Check className="size-3.5" />
        Saved
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
        <AlertCircle className="size-3.5 shrink-0" />
        {error ?? "Could not save."}
      </span>
    );
  }
  return null;
}

"use client";

import * as React from "react";
import {
  Check,
  CloudUpload,
  Loader2,
  ShieldCheck,
  X,
} from "lucide-react";

import { ManagedSettingLink, managedPanelStyle } from "@/components/managed-settings";
import { saveSchedule } from "@/lib/actions/snapshot-schedule";
import { DEFAULT_BACKUP_SCHEDULE } from "@beacon/shared/backup-policy-service";
import { Button } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import { SnapshotNowButton } from "./snapshot-now-button";
import { RemoteDialog } from "./remote-storage-card";

const DISMISS_KEY = "beacon.snapshots.onboardingDismissed";

// The sane default this onboarding turns on with one click: the shared default
// schedule (daily local snapshot at 04:00 UTC, keeping the last 7), but enabled.
// Derived from DEFAULT_BACKUP_SCHEDULE so new schedule fields can't drift.
const RECOMMENDED = {
  ...DEFAULT_BACKUP_SCHEDULE,
  enabled: true,
};

// localStorage-backed "dismissed" flag read via useSyncExternalStore — the
// React-blessed way to render from client-only state without a hydration
// mismatch or a setState-in-effect. The server snapshot is always "not
// dismissed", so the card renders during SSR and settles after hydration.
const dismissListeners = new Set<() => void>();

function subscribeDismiss(cb: () => void): () => void {
  dismissListeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    dismissListeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

function isDismissed(): boolean {
  return localStorage.getItem(DISMISS_KEY) === "1";
}

function dismissOnboarding(): void {
  localStorage.setItem(DISMISS_KEY, "1");
  for (const cb of dismissListeners) cb();
}

// First-run setup checklist. Guides toward complete protection — daily local
// snapshots AND an offsite copy — and self-hides once both are set up (or the
// admin dismisses it). It never auto-enables anything; a fresh install runs no
// surprise backup.
export function SnapshotsOnboarding({
  scheduleManaged,
  scheduleEnabled,
  hasRemotes,
}: {
  scheduleManaged: boolean;
  scheduleEnabled: boolean;
  hasRemotes: boolean;
}) {
  const dismissed = React.useSyncExternalStore(
    subscribeDismiss,
    isDismissed,
    () => false,
  );
  const [enabling, startEnable] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  // Nothing left to guide once both steps are done.
  if (dismissed || ((scheduleEnabled || scheduleManaged) && hasRemotes)) return null;

  const enable = () => {
    setError(null);
    startEnable(async () => {
      const res = await saveSchedule(RECOMMENDED);
      if (!res.ok) setError(res.error);
      // On success the page revalidates (schedule enabled); the step flips to
      // done and the offsite step stays until a remote is added.
    });
  };

  return (
    <section
      className={cn(
        "animate-fade-in relative mb-6 overflow-hidden rounded-block border border-primary/40 bg-card p-5 shadow-(--shadow-block-md)",
        "before:pointer-events-none before:absolute before:inset-0 before:z-10 before:rounded-block before:shadow-(--shadow-bevel)",
      )}
    >
      <button
        type="button"
        onClick={dismissOnboarding}
        aria-label="Dismiss"
        className="absolute right-2 top-2 z-20 grid size-7 place-items-center rounded-block text-text-faint transition-colors duration-(--duration-fast) hover:bg-muted/40 hover:text-foreground"
      >
        <X className="size-4" />
      </button>

      <div className="relative z-20">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="grid size-11 shrink-0 place-items-center rounded-block border border-primary/40 bg-primary/10 text-primary shadow-(--shadow-block-sm)"
          >
            <ShieldCheck className="size-5" />
          </span>
          <div>
            <h2 className="font-display text-lg text-foreground">
              Protect your world
            </h2>
            <p className="text-sm text-text-muted">
              Two steps to a world you can always get back.
            </p>
          </div>
        </div>

        <ol className="mt-4 grid gap-px overflow-hidden rounded-block border border-border-strong bg-border-strong">
          <Step
            index={1}
            done={scheduleEnabled}
            managed={scheduleManaged}
            title={scheduleManaged ? "Automatic snapshots" : "Daily snapshots"}
            description={scheduleManaged
              ? (scheduleEnabled ? "The schedule is set in beacon.yaml." : "The schedule is off in beacon.yaml.")
              : "Save-safe, at 04:00 UTC, keeping the last 7. Restore in a couple of clicks."}
            action={scheduleManaged ? <ManagedSettingLink /> : (
              <Button onClick={enable} disabled={enabling} size="sm">
                {enabling ? (
                  <Loader2 className="animate-(--animate-block-spin)" />
                ) : null}
                Turn on
              </Button>
            )}
          />
          <Step
            index={2}
            done={hasRemotes}
            title="Offsite copy"
            description="A lost disk shouldn't mean lost backups — copy snapshots to S3-compatible storage (R2, B2, Wasabi, S3)."
            action={
              <RemoteDialog>
                <Button variant="secondary" size="sm">
                  <CloudUpload /> Add offsite
                </Button>
              </RemoteDialog>
            }
          />
        </ol>

        {error ? (
          <p className="mt-3 rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="mt-3 flex items-center gap-2">
          <SnapshotNowButton
            kind="full"
            label="Take a one-off snapshot"
            variant="outline"
          />
        </div>
      </div>
    </section>
  );
}

function Step({
  index,
  done,
  managed,
  title,
  description,
  action,
}: {
  index: number;
  done: boolean;
  managed?: boolean;
  title: string;
  description: string;
  action: React.ReactNode;
}) {
  return (
    <li className={cn(
      "flex items-start gap-3 bg-card p-3.5",
      managed && "flex-wrap rounded-block border",
      managed && managedPanelStyle,
    )}>
      <span
        aria-hidden
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-full border font-display text-2xs shadow-(--shadow-block-sm)",
          done
            ? "border-success/50 bg-success/15 text-success"
            : "border-border-strong bg-muted/40 text-text-secondary",
        )}
      >
        {done ? <Check className="size-3.5" /> : index}
      </span>
      <div className={cn("min-w-0 flex-1", managed && "basis-48")}>
        <p className="font-display text-sm text-foreground">
          {title}
        </p>
        <p className="mt-0.5 text-xs text-text-muted">{description}</p>
      </div>
      <div className={managed ? "min-w-0" : "shrink-0"}>
        {done && !managed ? (
          <span className="inline-flex items-center gap-1 text-xs text-success">
            <Check className="size-3.5" /> Done
          </span>
        ) : (
          action
        )}
      </div>
    </li>
  );
}

"use client";
import { C } from "./palette";

import * as React from "react";
import { useActionState } from "react";
import { Archive, RefreshCw, Radio, AlertTriangle } from "lucide-react";
import {
  METRIC_RANGES,
  METRIC_RANGE_PLANS,
  type MetricRange,
} from "@beacon/shared/server-metrics";
import {
  Badge,
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  StatusDot,
  SubmitButton,
} from "@thoughts-on-things/beacon-ui";
import { startSnapshot } from "@/lib/actions/snapshot";
import { startRestart } from "@/lib/actions/lifecycle";

export type HealthTone = "online" | "warning" | "offline";

export function PerfToolbar({
  rangeKey,
  onRange,
  live,
  onLive,
  health,
  healthLabel,
  meta,
}: {
  rangeKey: MetricRange;
  onRange: (r: MetricRange) => void;
  live: boolean;
  onLive: (v: boolean) => void;
  health: HealthTone;
  healthLabel: string;
  meta: string;
}) {
  const healthColor =
    health === "online" ? C.accent : health === "warning" ? C.warn : C.danger;
  return (
    <div className="sticky top-0 z-20 -mx-4 mb-4 border-b border-border-strong bg-background/80 px-4 py-2.5 backdrop-blur-md backdrop-saturate-150 sm:-mx-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* status */}
        <div className="flex min-w-0 items-center gap-2.5">
          <StatusDot tone={health} pulse={health !== "offline"} />
          <div className="min-w-0">
            <span
              className="font-mono text-2xs tracking-[0.05em]"
              style={{ color: healthColor }}
            >
              {healthLabel}
            </span>
            <span className="ml-2 font-mono text-2xs text-text-faint">{meta}</span>
          </div>
        </div>

        {/* controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex gap-0.5 rounded-block border border-border-strong bg-secondary/40 p-0.5 shadow-(--shadow-bevel)"
            role="tablist"
            aria-label="Time range"
          >
            {METRIC_RANGES.map((rk) => {
              const on = rangeKey === rk;
              const isLive = rk === "live";
              return (
                <button
                  key={rk}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => onRange(rk)}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-[2px] px-3 font-pixel text-[11px] tracking-[0.06em] uppercase transition-colors",
                    on
                      ? "bg-(--accent)/14 text-(--accent)"
                      : "text-text-muted hover:bg-secondary/60 hover:text-foreground",
                  )}
                >
                  {isLive && (
                    <span
                      className={cn("size-1.5 rounded-full", on && live && "animate-pixel-pulse")}
                      style={{
                        background: on && live ? C.accent : "var(--color-text-faint)",
                      }}
                    />
                  )}
                  {METRIC_RANGE_PLANS[rk].label}
                </button>
              );
            })}
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => onLive(!live)}
            title="Pause or resume auto-refresh"
          >
            <Radio
              className="size-3"
              style={{ color: live ? C.accent : "var(--color-text-faint)" }}
            />
            {live ? "Streaming" : "Paused"}
          </Button>

          <BackupButton />
          <RestartButton />
        </div>
      </div>
    </div>
  );
}

function BackupButton() {
  const [, action] = useActionState(startSnapshot, null);
  return (
    <form action={action}>
      <input type="hidden" name="kind" value="full" />
      <input type="hidden" name="reason" value="Manual snapshot from performance console" />
      <SubmitButton variant="secondary" size="sm" pendingLabel="Starting…">
        <Archive className="size-3" /> Backup
      </SubmitButton>
    </form>
  );
}

function RestartButton() {
  const [state, action] = useActionState(startRestart, null);
  const [open, setOpen] = React.useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="primary" size="sm">
          <RefreshCw className="size-3" /> Restart
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <AlertTriangle className="size-4 text-warning" /> Restart the server?
          </DialogTitle>
          <DialogDescription>
            This kicks every player and takes the world down for a few seconds while the container
            restarts. The world is saved first. You&apos;ll land on the live operation log.
          </DialogDescription>
        </DialogHeader>
        {state && !state.ok && (
          <p className="rounded-block border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {state.error}
          </p>
        )}
        <form action={action}>
          <input
            type="hidden"
            name="reason"
            value="Restart from performance console"
          />
          <input type="hidden" name="warningMessage" value="Server restarting shortly — hold tight." />
          <input type="hidden" name="delaySeconds" value="10" />
          <DialogFooter>
            <Badge tone="muted" size="sm">
              10s warning to players
            </Badge>
            <span className="flex-1" />
            <DialogClose asChild>
              <Button variant="ghost" size="sm" type="button">
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton variant="destructive" size="sm" pendingLabel="Scheduling…">
              <RefreshCw className="size-3" /> Restart now
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

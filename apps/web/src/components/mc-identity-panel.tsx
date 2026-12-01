import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";

import type { McSyncStatus } from "@beacon/shared/db";

interface McIdentityPanelProps {
  /** Current verified MC username, if any. */
  mcUsername?: string | null;
  /** Reconciler-owned allowlist sync state for the persisted username. */
  syncStatus?: McSyncStatus;
  /** Compact mode drops the heading/description copy and renders inline. */
  compact?: boolean;
}

export function McIdentityPanel({
  mcUsername,
  syncStatus = "pending",
  compact = false,
}: McIdentityPanelProps) {
  const hasName = Boolean(mcUsername);

  const description = !mcUsername
    ? "No Minecraft player is linked to this account."
    : syncStatus === "synced"
      ? `${mcUsername} is on the server allowlist.`
      : syncStatus === "invalid"
        ? `${mcUsername} needs another Minecraft sign-in.`
        : `${mcUsername} is being added to the server.`;

  return (
    <div className="flex flex-col gap-3">
      {!compact ? (
        <p className="text-sm leading-relaxed text-muted-foreground">
          {description}
        </p>
      ) : null}
      <div className="rounded-block border border-border bg-muted/35 px-3 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-display text-base font-semibold text-foreground">
            {mcUsername ?? "Not linked"}
          </span>
          {hasName ? <SyncBadge status={syncStatus} /> : null}
        </div>
      </div>
    </div>
  );
}

function SyncBadge({ status }: { status: McSyncStatus }) {
  if (status === "synced") {
    return (
      <span className="inline-flex items-center gap-1.5 font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-accent-foreground">
        <CheckCircle2 aria-hidden className="size-3.5" />
        On allowlist
      </span>
    );
  }
  if (status === "invalid") {
    return (
      <span className="inline-flex items-center gap-1.5 font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-destructive">
        <AlertTriangle aria-hidden className="size-3.5" />
        Account not found
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
      <Loader2 aria-hidden className="size-3.5 animate-spin" />
      Syncing
    </span>
  );
}

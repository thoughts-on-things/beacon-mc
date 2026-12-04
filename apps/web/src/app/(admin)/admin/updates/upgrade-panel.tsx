"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RotateCcw,
  Rocket,
} from "lucide-react";

import {
  isTerminalPhase,
  type UpgradePhase,
  type UpgradeStatus,
} from "@beacon/shared/upgrade-status";
import { Button } from "@thoughts-on-things/beacon-ui";
import { applyUpgradeAction } from "@/lib/actions/upgrade";
import { usePoll } from "@/lib/use-poll";

const POLL_MS = 3000;
const REFRESH_AFTER_TERMINAL_MS = 1500;

const PHASE_LABEL: Record<UpgradePhase, string> = {
  starting: "Preparing…",
  pulling: "Pulling new images…",
  recreating: "Recreating services…",
  waiting: "Waiting for the stack to come back healthy…",
  succeeded: "Upgrade complete",
  "rolling-back": "Upgrade failed — rolling back…",
  rolledback: "Rolled back to the previous version",
  failed: "Upgrade failed",
};

export function UpgradePanel({
  target,
  initialStatus,
  initialActive,
}: {
  target: string;
  initialStatus: UpgradeStatus | null;
  initialActive: boolean;
}) {
  const router = useRouter();
  const [running, setRunning] = React.useState(initialActive);
  const [status, setStatus] = React.useState<UpgradeStatus | null>(
    initialStatus,
  );
  const [reconnecting, setReconnecting] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Poll a plain route, not a server action: server-action IDs can go stale
  // across the web image restart, while this endpoint survives rebuilds and
  // reads the shared upgrade-status file directly.
  usePoll(
    async () => {
      try {
        const res = await fetchUpgradeStatus();
        if (res === null) {
          setReconnecting(true);
          return;
        }
        setReconnecting(false);
        if (res.status) setStatus(res.status);
        if (res.status && isTerminalPhase(res.status.phase)) {
          setRunning(false);
        } else if (res.status && !res.active) {
          setRunning(false);
        }
      } catch {
        setReconnecting(true);
      }
    },
    POLL_MS,
    { enabled: running, immediate: true },
  );

  React.useEffect(() => {
    if (status?.phase !== "succeeded") return;
    const id = window.setTimeout(() => router.refresh(), REFRESH_AFTER_TERMINAL_MS);
    return () => window.clearTimeout(id);
  }, [router, status?.phase, status?.updatedAt]);

  const onApply = async () => {
    setStarting(true);
    setError(null);
    try {
      const res = await applyUpgradeAction(target);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      if (!res.started) {
        setError(res.reason ?? "Could not start the upgrade.");
        if (res.status) {
          setStatus(res.status);
          setRunning(true);
        }
        return;
      }
      setStatus(res.status);
      setRunning(true);
    } finally {
      setStarting(false);
    }
  };

  // Emergency exit: force-release the upgrade (removes the helper container,
  // finalizes the status file). No more "SSH in and docker rm" recovery.
  const onCancel = async (): Promise<string | null> => {
    try {
      const res = await fetch("/api/admin/upgrade/cancel", {
        method: "POST",
        headers: { accept: "application/json" },
      });
      const value = (await res.json().catch(() => null)) as {
        cancelled?: boolean;
        reason?: string | null;
        status?: UpgradeStatus | null;
      } | null;
      if (value?.cancelled) {
        if (value.status) setStatus(value.status);
        setRunning(false);
        return null;
      }
      return value?.reason ?? "Could not cancel the upgrade.";
    } catch {
      return "Could not reach the dashboard backend to cancel.";
    }
  };

  if (running) {
    return (
      <Progress
        status={status}
        reconnecting={reconnecting}
        target={target}
        onCancel={onCancel}
      />
    );
  }

  if (status && isTerminalPhase(status.phase)) {
    return <Terminal status={status} />;
  }

  if (status) {
    return <StaleStatus status={status} onCancel={onCancel} />;
  }

  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={onApply} disabled={starting}>
          {starting ? (
            <Loader2 className="animate-(--animate-block-spin)" />
          ) : (
            <Rocket />
          )}
          {starting ? "Starting…" : `Update to ${target}`}
        </Button>
        <span className="text-2xs text-text-faint">
          Recreates the Beacon stack. The server world is untouched; expect ~1–3
          minutes of dashboard downtime.
        </span>
      </div>
      {error ? (
        <p
          role="alert"
          className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

async function fetchUpgradeStatus(): Promise<{
  active: boolean;
  status: UpgradeStatus | null;
} | null> {
  try {
    const res = await fetch("/api/admin/upgrade/status", {
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const value = (await res.json()) as {
      active?: unknown;
      status?: UpgradeStatus | null;
    };
    if (typeof value.active !== "boolean") return null;
    return {
      active: value.active,
      status: value.status ?? null,
    };
  } catch {
    return null;
  }
}

function StaleStatus({
  status,
  onCancel,
}: {
  status: UpgradeStatus;
  onCancel: () => Promise<string | null>;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="mt-4 space-y-3 rounded-block border border-warning/45 bg-warning/10 px-3 py-3 text-sm text-text-secondary">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <div>
          <p className="font-medium text-foreground">
            Upgrade to {status.target} stopped reporting progress.
          </p>
          <p className="mt-1 text-xs text-text-faint">
            The helper looks dead. Clean up to release the upgrade lock, then
            check the host with <code className="font-mono">beacon status</code>{" "}
            and retry once the stack is healthy.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const reason = await onCancel();
            setBusy(false);
            if (reason) setError(reason);
            else window.location.reload();
          }}
        >
          {busy ? <Loader2 className="animate-(--animate-block-spin)" /> : <RotateCcw />}
          Clean up &amp; unlock
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => window.location.reload()}
        >
          Reload dashboard
        </Button>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

function Progress({
  status,
  reconnecting,
  target,
  onCancel,
}: {
  status: UpgradeStatus | null;
  reconnecting: boolean;
  target: string;
  onCancel: () => Promise<string | null>;
}) {
  const label = status ? PHASE_LABEL[status.phase] : "Preparing…";
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="mt-4 flex items-start gap-3 rounded-block border border-primary/45 bg-primary/10 px-3 py-3 text-sm text-text-secondary">
      <Loader2 className="mt-0.5 size-4 shrink-0 animate-(--animate-block-spin) text-primary" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium text-foreground">
          Upgrading to {status?.target ?? target}
        </p>
        <p>{status?.message ?? label}</p>
        {reconnecting ? (
          <p className="text-2xs text-text-faint">
            Dashboard is restarting as part of the upgrade — reconnecting…
          </p>
        ) : null}
        <div className="pt-1.5">
          {confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xs text-text-faint">
                Cancel now? The stack may be left mid-upgrade.
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  const reason = await onCancel();
                  setBusy(false);
                  setConfirming(false);
                  if (reason) setError(reason);
                }}
              >
                {busy ? <Loader2 className="animate-(--animate-block-spin)" /> : null}
                Cancel upgrade
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Keep going
              </Button>
            </div>
          ) : (
            <button
              type="button"
              className="text-2xs text-text-faint underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => setConfirming(true)}
            >
              Cancel upgrade…
            </button>
          )}
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </div>
    </div>
  );
}

function Terminal({ status }: { status: UpgradeStatus }) {
  const ok = status.phase === "succeeded";
  const rolledBack = status.phase === "rolledback";
  // On failure, pull the helper container's log tail — the helper is kept
  // around after a failed run precisely so this evidence survives.
  const [log, setLog] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (ok) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/admin/upgrade/log", {
          cache: "no-store",
          headers: { accept: "application/json" },
        });
        if (!res.ok) return;
        const value = (await res.json()) as { log?: string | null };
        if (!cancelled && value.log) setLog(value.log);
      } catch {
        // no log to show — the section is simply omitted
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ok, status.updatedAt]);
  return (
    <div
      className={`mt-4 space-y-3 rounded-block border px-3 py-3 text-sm ${
        ok
          ? "border-primary/45 bg-primary/10 text-text-secondary"
          : "border-warning/45 bg-warning/10 text-text-secondary"
      }`}
    >
      <div className="flex items-start gap-2.5">
        {ok ? (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        ) : (
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        )}
        <div>
          <p className="font-medium text-foreground">
            {ok
              ? `Upgraded to ${status.target}.`
              : rolledBack
                ? `Upgrade failed — rolled back to ${status.previous}.`
                : `Upgrade to ${status.target} failed.`}
          </p>
          {status.error ? (
            <p className="mt-1 text-xs text-text-faint">{status.error}</p>
          ) : status.message ? (
            <p className="mt-1 text-xs text-text-faint">{status.message}</p>
          ) : null}
        </div>
      </div>
      {log ? (
        <details className="rounded-block border border-border-strong bg-muted/30">
          <summary className="cursor-pointer px-3 py-2 text-xs text-text-muted">
            Upgrade log
          </summary>
          <pre className="max-h-72 overflow-auto px-3 pb-3 font-mono text-2xs leading-relaxed text-text-secondary">
            {log}
          </pre>
        </details>
      ) : null}
      <Button
        variant="secondary"
        size="sm"
        onClick={() => window.location.reload()}
      >
        <RotateCcw /> Reload dashboard
      </Button>
    </div>
  );
}

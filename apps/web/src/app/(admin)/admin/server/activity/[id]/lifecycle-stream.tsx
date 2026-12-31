"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import {
  AlertCircle,
  Archive,
  Boxes,
  Check,
  CircleDashed,
  Database,
  Loader2,
  Megaphone,
  PackageMinus,
  Plug,
  Power,
  PowerOff,
  Save,
  Server,
  ShieldCheck,
  XCircle,
} from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";
import {
  cancelScheduledOperation,
  type CancelOperationActionResult,
} from "@/lib/actions/lifecycle";
import { normalizeOperationPhase } from "@/lib/operation-labels";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { StatusDot } from "@thoughts-on-things/beacon-ui";

export type StreamOperation = {
  id: string;
  kind: string;
  status: "queued" | "running" | "succeeded" | "failed" | "canceled";
  phase: string | null;
  progress: number | null;
  errorMessage: string | null;
  // Persisted args for the op: used to derive whether the phase track
  // should include the conditional "warning" pre-phase.
  argsJson: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
};

export type StreamLog = {
  id: string;
  seq: number;
  ts: number;
  level: "info" | "warn" | "error";
  message: string;
  phase: string | null;
};

interface LifecycleStreamProps {
  initialOperation: StreamOperation;
  initialLog: StreamLog[];
}

type PhaseSpec = { key: string; label: string; icon: React.ReactNode };

function subscribeNoop() {
  return () => {};
}

function clientSnapshot() {
  return true;
}

function serverSnapshot() {
  return false;
}

// Phase scripts per operation kind. Order is load-bearing: we render
// each phase as a step indicator and "current phase" is the last one
// we've crossed into. The labels match what the executor emits so a
// missed `→ phase` event still gets the right rendering by inference
// from later log lines.
const WARNING_PHASE: PhaseSpec = {
  key: "warning",
  label: "Warning players",
  icon: <Megaphone />,
};

const VERIFYING_PHASE: PhaseSpec = {
  key: "verifying-server",
  label: "Verifying server",
  icon: <Plug />,
};

const PHASE_SCRIPTS: Record<string, PhaseSpec[]> = {
  "lifecycle.restart": [
    { key: "stopping", label: "Stopping", icon: <Power /> },
    { key: "waiting-healthcheck", label: "Booting", icon: <Server /> },
    VERIFYING_PHASE,
    { key: "done", label: "Ready", icon: <ShieldCheck /> },
  ],
  "lifecycle.stop": [
    { key: "stopping", label: "Stopping", icon: <Power /> },
    { key: "verifying-stop", label: "Saving world", icon: <ShieldCheck /> },
    { key: "done", label: "Stopped", icon: <PowerOff /> },
  ],
  "lifecycle.start": [
    { key: "starting", label: "Starting", icon: <Power /> },
    { key: "waiting-healthcheck", label: "Booting", icon: <Server /> },
    VERIFYING_PHASE,
    { key: "done", label: "Ready", icon: <ShieldCheck /> },
  ],
  "lifecycle.recreate": [
    { key: "stopping", label: "Stopping", icon: <Power /> },
    { key: "removing", label: "Removing", icon: <PackageMinus /> },
    { key: "creating", label: "Recreating", icon: <Boxes /> },
    { key: "waiting-healthcheck", label: "Booting", icon: <Server /> },
    VERIFYING_PHASE,
    { key: "done", label: "Ready", icon: <ShieldCheck /> },
  ],
  "mods.apply": [
    { key: "backup", label: "Backup", icon: <Archive /> },
    { key: "preparing", label: "Preparing", icon: <Database /> },
    { key: "flushing", label: "Flushing world", icon: <Save /> },
    { key: "archiving", label: "Archiving", icon: <Database /> },
    { key: "finalizing", label: "Finalizing backup", icon: <ShieldCheck /> },
    { key: "applying-mods", label: "Applying mods", icon: <Boxes /> },
    { key: "stopping", label: "Stopping", icon: <Power /> },
    { key: "creating", label: "Recreating", icon: <Boxes /> },
    { key: "waiting-healthcheck", label: "Booting", icon: <Server /> },
    VERIFYING_PHASE,
    { key: "done", label: "Ready", icon: <ShieldCheck /> },
  ],
  "loadout.activate": [
    { key: "backup", label: "Backup", icon: <Archive /> },
    { key: "archiving", label: "Archiving", icon: <Database /> },
    { key: "applying-loadout", label: "Applying loadout", icon: <Boxes /> },
    { key: "stopping", label: "Stopping", icon: <Power /> },
    { key: "creating", label: "Recreating", icon: <Boxes /> },
    { key: "waiting-healthcheck", label: "Booting", icon: <Server /> },
    VERIFYING_PHASE,
    { key: "done", label: "Ready", icon: <ShieldCheck /> },
  ],
};

// A recreate only snapshots the world when the change needs it (a new
// Minecraft version, or a plugin toggle).
const SNAPSHOT_PHASES: PhaseSpec[] = [
  { key: "backup", label: "Backup", icon: <Archive /> },
  { key: "archiving", label: "Archiving", icon: <Database /> },
];

// Builds the phase track for an operation, prepending the conditional
// "warning" phase iff the op was scheduled with a non-zero delay. The
// args are persisted on the op row so we can detect this at render time
// without needing a separate field. Whether a recreate takes a snapshot is
// decided while it runs, so that shows in its log instead.
function phasesFor(op: StreamOperation, log: StreamLog[]): PhaseSpec[] {
  const script = PHASE_SCRIPTS[op.kind] ?? PHASE_SCRIPTS["lifecycle.restart"]!;
  const snapshots =
    op.kind === "lifecycle.recreate" && log.some((l) => l.phase === "backup");
  const base = snapshots ? [...SNAPSHOT_PHASES, ...script] : script;
  const args = parseArgs(op);
  if (args.delaySeconds && args.delaySeconds > 0) {
    return [WARNING_PHASE, ...base];
  }
  return base;
}

function parseArgs(op: StreamOperation): {
  delaySeconds?: number;
  warningMessage?: string;
} {
  if (!op.argsJson) return {};
  try {
    const parsed = JSON.parse(op.argsJson) as Record<string, unknown>;
    return {
      delaySeconds:
        typeof parsed.delaySeconds === "number" ? parsed.delaySeconds : undefined,
      warningMessage:
        typeof parsed.warningMessage === "string"
          ? parsed.warningMessage
          : undefined,
    };
  } catch {
    return {};
  }
}

export function LifecycleStream({
  initialOperation,
  initialLog,
}: LifecycleStreamProps) {
  const router = useRouter();
  const [op, setOp] = React.useState<StreamOperation>(initialOperation);
  const [log, setLog] = React.useState<StreamLog[]>(initialLog);
  const lastSeqRef = React.useRef<number>(
    initialLog.length > 0 ? initialLog[initialLog.length - 1]!.seq : 0,
  );
  const [connected, setConnected] = React.useState<boolean>(false);
  const [cancelResult, setCancelResult] =
    React.useState<CancelOperationActionResult | null>(null);
  const useLocalTime = React.useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );

  const terminal =
    op.status === "succeeded" ||
    op.status === "failed" ||
    op.status === "canceled";
  const canCancel = op.status === "running" && op.phase === "warning";

  const cancelAction = async (formData: FormData) => {
    const res = await cancelScheduledOperation(null, formData);
    setCancelResult(res);
    if (res.ok && res.operation) {
      setOp(res.operation);
      router.refresh();
    }
  };

  React.useEffect(() => {
    if (terminal) return;
    const url = `/api/admin/operations/${op.id}/stream?since=${lastSeqRef.current}`;
    const es = new EventSource(url);

    es.onopen = () => setConnected(true);

    es.addEventListener("operation", (ev) => {
      try {
        const next = JSON.parse((ev as MessageEvent).data) as StreamOperation;
        setOp((prev) => ({ ...prev, ...next }));
      } catch {
        /* ignore */
      }
    });
    es.addEventListener("log", (ev) => {
      try {
        const entry = JSON.parse((ev as MessageEvent).data) as StreamLog;
        setLog((prev) => {
          if (prev.some((p) => p.seq === entry.seq)) return prev;
          const next = [...prev, entry];
          next.sort((a, b) => a.seq - b.seq);
          return next;
        });
        if (entry.seq > lastSeqRef.current) {
          lastSeqRef.current = entry.seq;
        }
      } catch {
        /* ignore */
      }
    });
    es.addEventListener("done", () => {
      setConnected(false);
      es.close();
      // Refresh the server-rendered shell so the history list and any
      // adjacent server data picks up the terminal state.
      router.refresh();
    });
    es.onerror = () => {
      setConnected(false);
    };

    return () => {
      es.close();
      setConnected(false);
    };
  }, [op.id, terminal, router]);

  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    // Sticky-to-bottom for the log pane.
    el.scrollTop = el.scrollHeight;
  }, [log.length]);

  const phases = phasesFor(op, log);
  const currentPhaseIndex = computeCurrentPhase(op, phases);
  const fillPct = computeProgressPercent(op, currentPhaseIndex, phases);

  return (
    <div className="space-y-5">
      <PhaseTrack
        phases={phases}
        currentIndex={currentPhaseIndex}
        status={op.status}
        fillPct={fillPct}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="inline-flex items-center gap-2 text-text-secondary">
          <StreamStatusBadge status={op.status} connected={connected} />
          {op.phase ? (
            <span className="font-mono text-2xs uppercase tracking-[0.18em] text-text-faint">
              {op.phase}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCancel ? (
            <form action={cancelAction}>
              <input type="hidden" name="operationId" value={op.id} />
              <CancelSubmit />
            </form>
          ) : null}
          <div className="font-mono text-2xs text-text-faint">
            {formatDuration(op.startedAt, op.endedAt)}
          </div>
        </div>
      </div>

      {cancelResult?.ok === false ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden />
          <p>{cancelResult.error}</p>
        </div>
      ) : cancelResult?.ok && !cancelResult.canceled ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-block border border-warning/55 bg-warning/15 px-3 py-2 text-sm text-warning"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden />
          <p>{cancelReasonCopy(cancelResult.reason)}</p>
        </div>
      ) : null}

      {op.status === "failed" && op.errorMessage ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden />
          <p className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {op.errorMessage}
          </p>
        </div>
      ) : null}

      <LogPane
        log={log}
        scrollerRef={scrollerRef}
        useLocalTime={useLocalTime}
      />
    </div>
  );
}

interface PhaseTrackProps {
  phases: PhaseSpec[];
  currentIndex: number;
  status: StreamOperation["status"];
  fillPct: number;
}

function PhaseTrack({ phases, currentIndex, status, fillPct }: PhaseTrackProps) {
  const failed = status === "failed";
  const canceled = status === "canceled";
  const done = status === "succeeded";
  const cols = phases.length;
  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  // Half-cell inset so the connector sits between the first and last
  // dot centers regardless of column count.
  const insetPct = 100 / (cols * 2);

  React.useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || currentIndex < 0 || cols < 1) return;
    const cellWidth = scroller.scrollWidth / cols;
    scroller.scrollLeft = Math.max(
      0,
      cellWidth * currentIndex - (scroller.clientWidth - cellWidth) / 2,
    );
  }, [cols, currentIndex]);

  return (
    <div
      ref={scrollerRef}
      className="overflow-x-auto pb-2 [scrollbar-width:thin]"
    >
      <div
        className="relative grid gap-2"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(5rem, 1fr))` }}
      >
        {/* Connector: sits behind the dots. Width animates with progress. */}
        <div
          aria-hidden
          className="pointer-events-none absolute top-4 h-1 rounded-[1px] bg-border"
          style={{
            left: `${insetPct}%`,
            right: `${insetPct}%`,
          }}
        />
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-4 h-1 rounded-[1px]",
            "transition-[width] duration-(--duration-base) ease-(--ease-standard)",
            failed ? "bg-destructive" : canceled ? "bg-warning" : "bg-primary",
          )}
          style={{
            left: `${insetPct}%`,
            width: `calc((100% - ${insetPct * 2}%) * ${fillPct} / 100)`,
          }}
        />
        {phases.map((phase, i) => {
          const reached = i <= currentIndex;
          const active = i === currentIndex && !done && !failed && !canceled;
          const isFailedHere = failed && i === Math.max(currentIndex, 0);
          const isCanceledHere = canceled && i === Math.max(currentIndex, 0);
          // Drives the keyed wrapper below: when a phase advances, the
          // icon state changes, the wrapper remounts and `block-pop`
          // replays: so the new icon pops in instead of hard-cutting.
          const iconState = active
            ? "active"
            : isFailedHere
              ? "failed"
              : isCanceledHere
                ? "canceled"
                : reached
                  ? "reached"
                  : "pending";
          return (
            <div
              key={phase.key}
              className="relative flex flex-col items-center text-center"
            >
              <div
                className={cn(
                  "relative z-10 grid size-9 place-items-center rounded-block border shadow-(--shadow-block-sm)",
                  "transition-[background-color,border-color,color,box-shadow]",
                  "duration-(--duration-fast) ease-(--ease-standard)",
                  reached && !failed && !canceled
                    ? "border-primary/60 bg-primary text-primary-foreground"
                    : isFailedHere
                      ? "border-destructive/60 bg-destructive text-destructive-foreground"
                      : isCanceledHere
                        ? "border-warning/60 bg-warning/15 text-warning"
                        : "border-border-strong bg-muted/60 text-text-faint",
                  active && "shadow-(--shadow-block-glow)",
                )}
                aria-current={active ? "step" : undefined}
              >
                {/* Keyed so a phase change replays block-pop. The pop
                    (scale/translate) lives on this wrapper; block-spin
                    (rotate) lives on the inner icon: separate elements
                    so the two transforms don't clobber each other. */}
                <span
                  key={iconState}
                  className="grid place-items-center animate-(--animate-block-pop)"
                >
                  {active ? (
                    <Loader2 className="size-4 animate-(--animate-block-spin)" />
                  ) : isFailedHere ? (
                    <AlertCircle className="size-4" />
                  ) : isCanceledHere ? (
                    <XCircle className="size-4" />
                  ) : reached ? (
                    <Check className="size-4" />
                  ) : (
                    <CircleDashed className="size-4" />
                  )}
                </span>
              </div>
              <div
                className={cn(
                  "mt-2 font-pixel text-2xs uppercase tracking-[0.16em]",
                  reached && !failed && !canceled
                    ? "text-foreground"
                    : isFailedHere
                      ? "text-destructive"
                      : isCanceledHere
                        ? "text-warning"
                        : "text-text-faint",
                )}
              >
                {phase.label}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StreamStatusBadge({
  status,
  connected,
}: {
  status: StreamOperation["status"];
  connected: boolean;
}) {
  if (status === "succeeded") {
    return (
      <Badge tone="success">
        <Check className="size-3" /> Succeeded
      </Badge>
    );
  }
  if (status === "failed") {
    return (
      <Badge tone="danger">
        <AlertCircle className="size-3" /> Failed
      </Badge>
    );
  }
  if (status === "canceled") {
    return (
      <Badge tone="warning">
        <XCircle className="size-3" /> Canceled
      </Badge>
    );
  }
  if (status === "running") {
    return (
      <Badge tone="primary">
        <StatusDot tone="online" pulse size="xs" />
        Running{connected ? "" : " · reconnecting"}
      </Badge>
    );
  }
  return (
    <Badge tone="muted">
      <CircleDashed className="size-3" /> Queued
    </Badge>
  );
}

// True for log lines piped from the Minecraft container, which carry their
// own `[HH:MM:SS …]:` header (Paper `[21:54:39 INFO]:` and vanilla/Fabric
// `[21:54:39] [Server thread/INFO]:` both match). Beacon's own lines —
// `→ stopping`, `created new container …`, `server ping ok: …` — never do.
// Purely cosmetic, so a miss just falls back to Beacon styling.
function isServerLogLine(message: string): boolean {
  return /^\[\d{1,2}:\d{2}:\d{2}\b/.test(message);
}

function LogPane({
  log,
  scrollerRef,
  useLocalTime,
}: {
  log: StreamLog[];
  scrollerRef: React.MutableRefObject<HTMLDivElement | null>;
  useLocalTime: boolean;
}) {
  return (
    <div
      ref={scrollerRef}
      className={cn(
        "max-h-[28rem] overflow-y-auto rounded-block border border-border-strong",
        "bg-background/60 p-3 font-mono text-2xs leading-relaxed",
        "shadow-[inset_0_2px_0_rgba(0,0,0,0.40),inset_0_-1px_0_rgba(255,255,255,0.04)]",
      )}
      role="log"
      aria-live="polite"
      aria-relevant="additions"
    >
      {log.length === 0 ? (
        <p className="text-text-faint">Waiting for output…</p>
      ) : (
        <ul className="space-y-0.5">
          {log.map((entry) => {
            // Lines forwarded from the Minecraft container keep their own
            // `[HH:MM:SS LEVEL]:` header; Beacon's own orchestration lines
            // never start that way. Give server output a quiet left rule so
            // the two read as distinct streams in one pane.
            const fromServer = isServerLogLine(entry.message);
            return (
              <li
                key={entry.id}
                className="grid grid-cols-[5rem_1fr] items-baseline gap-2 break-words"
              >
                <span className="text-text-faint">
                  {formatTime(entry.ts, useLocalTime)}
                </span>
                <span
                  className={cn(
                    "whitespace-pre-wrap border-l-2 border-transparent pl-2",
                    fromServer && "border-primary/30",
                    entry.level === "error"
                      ? "text-destructive"
                      : entry.level === "warn"
                        ? "text-warning"
                        : fromServer
                          ? "text-text-faint"
                          : "text-text-secondary",
                  )}
                >
                  {entry.message}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function computeCurrentPhase(
  op: StreamOperation,
  phases: PhaseSpec[],
): number {
  if (op.status === "queued") return -1;
  if (op.status === "succeeded") return phases.length - 1;
  if (op.status === "canceled") {
    const warningIdx = phases.findIndex((p) => p.key === "warning");
    return warningIdx >= 0 ? warningIdx : 0;
  }
  const phase = normalizeOperationPhase(op.phase);
  const idx = phases.findIndex((p) => p.key === phase);
  if (idx >= 0) return idx;
  return op.status === "running" ? 0 : -1;
}

function CancelSubmit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="outline" size="sm" disabled={pending}>
      <XCircle className={pending ? "animate-(--animate-block-spin)" : undefined} />
      {pending ? "Canceling…" : "Cancel operation"}
    </Button>
  );
}

function cancelReasonCopy(
  reason: "not_found" | "terminal" | "not_cancelable" | undefined,
): string {
  if (reason === "not_found") return "Operation no longer exists.";
  if (reason === "terminal") return "Operation already finished.";
  return "Operation has already left the warning phase and cannot be canceled safely.";
}

function computeProgressPercent(
  op: StreamOperation,
  phaseIdx: number,
  phases: PhaseSpec[],
): number {
  if (op.status === "succeeded") return 100;
  const total = phases.length;
  if (phaseIdx < 0) return 0;
  if (total <= 1) return 0;
  return Math.round((phaseIdx / (total - 1)) * 100);
}

function formatTime(ms: number, useLocalTime: boolean): string {
  const d = new Date(ms);
  const hh = String(useLocalTime ? d.getHours() : d.getUTCHours()).padStart(
    2,
    "0",
  );
  const mm = String(useLocalTime ? d.getMinutes() : d.getUTCMinutes()).padStart(
    2,
    "0",
  );
  const ss = String(useLocalTime ? d.getSeconds() : d.getUTCSeconds()).padStart(
    2,
    "0",
  );
  return `${hh}:${mm}:${ss}`;
}

function formatDuration(
  startedAt: number | null,
  endedAt: number | null,
): string {
  if (!startedAt) return "";
  const end = endedAt ?? Date.now();
  const secs = Math.max(0, Math.round((end - startedAt) / 1000));
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

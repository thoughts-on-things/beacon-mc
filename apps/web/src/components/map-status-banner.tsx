"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Clock3, Loader2, MapPinned, RotateCw } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";
import { usePoll } from "@/lib/use-poll";

// Mirrors the map.status RPC output. Kept inline rather than
// imported from @beacon/shared so the client bundle doesn't need to
// pull in the verb registry.
export type MapStatus = {
  state:
    | "disabled"
    | "initializing"
    | "rendering"
    | "ready"
    | "world-load-failed"
    | "missing-resources"
    | "binary-missing"
    | "crashed";
  // "live" while the continuous sidecar streams the world; "scheduled"
  // for batch render passes.
  mode: "live" | "scheduled";
  version: string;
  lastExitCode: number | null;
  mapIds: string[];
  lastMessage: string;
  updatedAt: number;
  renderProgress: {
    task: string;
    percent: number;
    eta: string | null;
    updatedAt: number;
  } | null;
  lastRenderedAt: number | null;
  renderStartedAt: number | null;
  lastRenderDurationMs: number | null;
};

// Drives the renderer status surface on /map. Controlled: the shell owns
// the single /api/live/map poll and passes the current snapshot down, so
// the banner, the world plate, and the mode-drift check never race three
// separate polls. Ready state stays a compact chip (used on the pre-viewer
// screen); active/error states expand into a card with Vantage's real
// progress when available.
export function MapStatusBanner({
  status,
  className,
}: {
  status: MapStatus;
  className?: string;
}) {
  const [now, setNow] = React.useState(status.updatedAt);

  // Tick the relative-time clock while foregrounded so "updated Ns ago"
  // stays honest; usePoll refreshes it on return after a hidden stretch.
  usePoll(() => setNow(Date.now()), 1_000);

  const surface = STATUS_SURFACE[status.state];
  const compact = status.state === "ready";

  return (
    <section
      role={surface.tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-block text-sm",
        compact
          ? "inline-flex max-w-full border px-2.5 py-1.5 shadow-(--shadow-block-sm)"
          : "border-2 px-3 py-2.5 shadow-(--shadow-block-md)",
        surface.tone === "error"
          ? "border-destructive/60 bg-card text-destructive"
          : surface.tone === "warn"
            ? "border-warning/55 bg-card text-warning"
            : "border-border-strong bg-card text-text-secondary",
        className,
      )}
    >
      {compact ? (
        <CompactStatus status={status} surface={surface} now={now} />
      ) : (
        <div className="flex items-start gap-3">
          <span
            aria-hidden
            className={cn(
              "mt-0.5 grid size-8 shrink-0 place-items-center rounded-block border shadow-(--shadow-block-sm)",
              surface.tone === "error"
                ? "border-destructive/45 bg-destructive/10"
                : surface.tone === "warn"
                  ? "border-warning/45 bg-warning/10"
                  : "border-primary/35 bg-primary/10",
            )}
          >
            <surface.icon
              className={cn(
                "size-4",
                surface.spin ? "animate-(--animate-block-spin)" : null,
              )}
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate font-pixel text-2xs font-semibold uppercase tracking-[0.16em]">
                {surface.title}
              </h2>
              {status.version ? (
                <span className="hidden shrink-0 font-mono text-2xs text-text-faint sm:inline">
                  v{status.version}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
              {status.lastMessage || surface.fallbackMessage("Vantage")}
            </p>
            <RenderProgress status={status} now={now} />
            <StatusDetails status={status} now={now} />
          </div>
        </div>
      )}
    </section>
  );
}

type StatusSurface = {
  tone: "info" | "warn" | "error";
  icon: typeof MapPinned;
  title: string;
  // Shown only when the status carries no lastMessage; parameterized on the
  // active engine so a Vantage render never reads as Vantage advice.
  fallbackMessage: (engine: string) => string;
  spin?: boolean;
};

const STATUS_SURFACE: Record<MapStatus["state"], StatusSurface> = {
  disabled: {
    tone: "warn",
    icon: MapPinned,
    title: "Map renderer paused",
    fallbackMessage: () =>
      "The map renderer isn't active. The map shows the last cached tiles, if any.",
  },
  initializing: {
    tone: "info",
    icon: Loader2,
    title: "Starting map renderer",
    fallbackMessage: (engine) =>
      `Bringing up ${engine}. Tiles will start appearing within a few minutes.`,
    spin: true,
  },
  rendering: {
    tone: "info",
    icon: RotateCw,
    title: "Re-rendering",
    fallbackMessage: (engine) =>
      `${engine} is still rendering terrain. Black gaps or low-detail islands are expected until this pass finishes.`,
    spin: true,
  },
  ready: {
    tone: "info",
    icon: CheckCircle2,
    title: "Map live",
    fallbackMessage: () =>
      "Renderer idle. The map is showing the latest completed tiles.",
  },
  "world-load-failed": {
    tone: "error",
    icon: AlertTriangle,
    title: "Map paused: world data unreadable",
    fallbackMessage: () =>
      "Vantage couldn't read the current world. Check the admin-rpc logs for the parse error.",
  },
  "missing-resources": {
    tone: "error",
    icon: AlertTriangle,
    title: "Map paused: missing resources",
    fallbackMessage: () =>
      "The renderer couldn't download the resources it needs to render. Check the admin-rpc logs for the download error.",
  },
  "binary-missing": {
    tone: "error",
    icon: AlertTriangle,
    title: "Map paused: Vantage not installed",
    fallbackMessage: () =>
      "The Vantage renderer binary isn't installed in this deployment. Rebuild the admin-rpc image or configure VANTAGE_BIN.",
  },
  crashed: {
    tone: "error",
    icon: AlertTriangle,
    title: "Map renderer crashed",
    fallbackMessage: (engine) =>
      `The ${engine} renderer subprocess exited unexpectedly. Check the admin-rpc logs; admin-rpc will keep trying to restart it.`,
  },
};

function CompactStatus({
  status,
  surface,
  now,
}: {
  status: MapStatus;
  surface: StatusSurface;
  now: number;
}) {
  const fresh =
    status.mode === "live"
      ? "streaming world changes"
      : status.lastRenderedAt
        ? `updated ${formatAgo(status.lastRenderedAt, now)}`
        : "waiting for first pass";
  return (
    <div className="flex min-w-0 items-center gap-2">
      <surface.icon className="size-3.5 shrink-0 text-primary" aria-hidden />
      <span className="truncate font-pixel text-2xs font-semibold uppercase tracking-[0.14em] text-foreground">
        {surface.title}
      </span>
      <span className="hidden h-3 w-px shrink-0 bg-border-strong sm:block" />
      <span className="truncate font-mono text-2xs text-text-faint">{fresh}</span>
      {status.mapIds.length > 0 ? (
        <span className="hidden shrink-0 font-mono text-2xs text-text-faint sm:inline">
          {status.mapIds.length} map{status.mapIds.length === 1 ? "" : "s"}
        </span>
      ) : null}
    </div>
  );
}

function StatusDetails({
  status,
  now,
}: {
  status: MapStatus;
  now: number;
}) {
  const details: Array<{ icon: typeof Clock3; text: string }> = [];
  if (status.state === "rendering" && status.renderStartedAt) {
    details.push({
      icon: Clock3,
      text: `Rendering for ${formatDuration(now - status.renderStartedAt)}`,
    });
  }
  if (status.lastRenderedAt) {
    details.push({
      icon: CheckCircle2,
      text: `Last pass ${formatAgo(status.lastRenderedAt, now)}`,
    });
  } else if (status.state === "rendering" || status.state === "initializing") {
    details.push({
      icon: MapPinned,
      text:
        status.mode === "live"
          ? "Tiles bake on demand — first look at an area takes a moment"
          : "Initial render can take 10-20+ min",
    });
  }
  if (status.lastRenderDurationMs) {
    details.push({
      icon: Clock3,
      text: `Previous ${formatDuration(status.lastRenderDurationMs)}`,
    });
  }
  if (status.mapIds.length > 0) {
    details.push({
      icon: MapPinned,
      text: `${status.mapIds.length} map${status.mapIds.length === 1 ? "" : "s"}`,
    });
  }
  if (details.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-2xs text-text-faint">
      {details.map(({ icon: Icon, text }) => (
        <span key={text} className="inline-flex items-center gap-1">
          <Icon className="size-3" aria-hidden />
          {text}
        </span>
      ))}
    </div>
  );
}

function RenderProgress({
  status,
  now,
}: {
  status: MapStatus;
  now: number;
}) {
  if (status.state !== "rendering") return null;
  const engine = "Vantage";
  const progress = status.renderProgress;
  const percent = progress ? clamp(progress.percent, 0, 100) : null;
  const elapsedMs = status.renderStartedAt ? now - status.renderStartedAt : 0;
  return (
    <div className="mt-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate font-mono text-2xs text-text-secondary">
            {progress ? formatTask(progress.task) : `${engine} render pass active`}
          </div>
          <div className="mt-0.5 truncate font-mono text-2xs text-text-faint">
            {progress
              ? `Progress reported by ${engine}`
              : elapsedMs >= 10_000
                ? `${engine} has not emitted a percent yet`
                : `Waiting for ${engine}'s first progress tick`}
          </div>
        </div>
        <div className="shrink-0 text-right font-mono">
          <div className="text-xs tabular-nums text-foreground">
            {percent !== null ? `${formatPercent(percent)}%` : formatDuration(elapsedMs)}
          </div>
          <div className="text-2xs text-text-faint">
            {progress?.eta
              ? `ETA ${progress.eta}`
              : percent !== null
                ? "complete"
                : "elapsed"}
          </div>
        </div>
      </div>
      <div className="relative h-2 overflow-hidden rounded-block border border-border-strong bg-muted shadow-(--shadow-bevel)">
        {percent === null ? (
          <span className="absolute inset-y-0 left-0 w-1/3 animate-(--animate-pixel-shimmer) bg-primary/70 shadow-(--shadow-block-glow)" />
        ) : (
          <span
            className="absolute inset-y-0 left-0 bg-primary shadow-(--shadow-block-glow) transition-[width] duration-(--duration-slow) ease-(--ease-emphasized)"
            style={{ width: `${percent}%` }}
          />
        )}
      </div>
      <RenderTiles percent={percent} />
      <div className="mt-1.5 flex items-center justify-between gap-3 font-mono text-2xs text-text-faint">
        <span>
          {percent !== null
            ? `sample ${formatAgo(progress!.updatedAt, now)}`
            : `percent unavailable until ${engine} reports it`}
        </span>
        <span>{status.mapIds.length} map{status.mapIds.length === 1 ? "" : "s"}</span>
      </div>
    </div>
  );
}

function RenderTiles({ percent }: { percent: number | null }) {
  const active = percent === null ? 5 : Math.max(1, Math.ceil((percent / 100) * 12));
  return (
    <div className="mt-2 grid grid-cols-12 gap-1" aria-hidden>
      {Array.from({ length: 12 }, (_, index) => {
        const lit = percent === null ? index % 4 === 1 : index < active;
        return (
          <span
            key={index}
            className={cn(
              "h-3 rounded-block border border-border-strong shadow-(--shadow-bevel)",
              lit
                ? "animate-(--animate-pixel-pulse) bg-primary/70"
                : "bg-muted/60",
            )}
            style={{ animationDelay: `${index * 0.08}s` }}
          />
        );
      })}
    </div>
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatPercent(value: number): string {
  return value >= 10 ? value.toFixed(1) : value.toFixed(2);
}

function formatTask(task: string): string {
  return task.replace(/^preparing map '([^']+)' update$/i, "Preparing $1")
    .replace(/^updating map '([^']+)'$/i, "Updating $1");
}

export function formatAgo(ts: number, now: number): string {
  const delta = Math.max(0, now - ts);
  if (delta < 60_000) return "just now";
  return `${formatDuration(delta)} ago`;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder > 0 ? `${hours}h ${remainder}m` : `${hours}h`;
}

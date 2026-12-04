"use client";

import * as React from "react";
import Link from "next/link";
import {
  Activity,
  Clock,
  ExternalLink,
  EyeOff,
  Loader2,
  Moon,
  Server,
  Signal,
  Tag,
} from "lucide-react";

import { usePoll } from "@/lib/use-poll";
import type { MinecraftServerStatus } from "@/lib/server-status";
import type { ServerMaintenance } from "@/lib/operation-labels";
import { cn } from "@thoughts-on-things/beacon-ui";
import { StatusDot, type StatusTone } from "@thoughts-on-things/beacon-ui";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@thoughts-on-things/beacon-ui";

type PublicStatus = Omit<MinecraftServerStatus, "diagnostics" | "error"> & {
  diagnostics?: MinecraftServerStatus["diagnostics"];
  error?: string | null;
  maintenance?: ServerMaintenance | null;
};

interface ServerStatusPillProps {
  className?: string;
  showDiagnostics?: boolean;
  isAdmin?: boolean;
}

const POLL_MS = 15_000;
// While the server is down or updating, the interesting transition is
// "back online". Poll faster so recovery feels responsive without
// hammering the endpoint during steady state.
const FAST_POLL_MS = 5_000;

export function ServerStatusPill({
  className,
  showDiagnostics = false,
  isAdmin = false,
}: ServerStatusPillProps) {
  const [status, setStatus] = React.useState<PublicStatus | null>(null);
  const [failed, setFailed] = React.useState(false);

  // While the server is down or updating, the interesting transition is
  // "back online", so the callback returns FAST_POLL_MS to poll faster;
  // steady-state online settles back to POLL_MS. usePoll also pauses the
  // loop entirely while the tab is backgrounded.
  usePoll(
    async () => {
      try {
        const res = await fetch("/api/server/status", { cache: "no-store" });
        const body = (await res.json()) as PublicStatus;
        setStatus(body);
        setFailed(!res.ok && body.status !== "offline");
        const fast = body.status !== "online" || Boolean(body.maintenance);
        return fast ? FAST_POLL_MS : POLL_MS;
      } catch {
        setFailed(true);
        return FAST_POLL_MS;
      }
    },
    POLL_MS,
    { immediate: true },
  );

  const maintenance = status?.maintenance ?? null;
  const isOnline = status?.status === "online";
  const isOffline = status?.status === "offline" || failed;
  // Online but not answering Server List Pings: hidden from public lists and
  // scanners, tracked by Beacon over RCON. Still a green "online" state — it's
  // up and joinable — just flagged as hidden.
  const isStealth = isOnline && Boolean(status?.stealth);
  const isSleeping = isOnline && Boolean(status?.sleeping);
  const players = status?.players ?? { online: null, max: null };
  const version = status?.version ?? { name: null, protocol: null };
  // Maintenance only takes visual precedence when the server isn't
  // actually serving players: a routine backup while everyone's online
  // shouldn't flip the pill out of its green "online" state.
  const isMaintaining = Boolean(maintenance) && !isOnline;

  const tone: StatusTone = isMaintaining
    ? "warning"
    : isOnline
      ? "online"
      : isOffline
        ? "offline"
        : "neutral";

  const compactLabel = !status
    ? failed
      ? "—"
      : "…"
    : isMaintaining
      ? "Update"
        : status.status === "offline"
          ? "Down"
          : isSleeping
            ? "Sleep"
            : `${players.online ?? "?"}/${players.max ?? "?"}`;

  const ariaLabel = !status
    ? failed
      ? "Server status unavailable"
      : "Checking server status"
    : isMaintaining
      ? `Server is updating: ${maintenance?.kindLabel ?? "maintenance in progress"}`
      : status.status === "offline"
        ? "Server is offline"
        : isSleeping
          ? "Server is sleeping and will wake automatically when a player connects"
          : `${players.online ?? "?"} of ${players.max ?? "?"} players online${
              isStealth ? " — hidden from server lists (stealth mode)" : ""
            }`;

  const checkedAt = status
    ? new Date(status.checkedAt).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      })
    : null;

  return (
    <Popover>
      <PopoverTrigger
        aria-label={ariaLabel}
        className={cn(
          "inline-flex h-9 items-center gap-1.5 rounded-block border-2 bg-card/70 px-2.5",
          "font-pixel text-2xs font-semibold uppercase tracking-[0.12em] tabular-nums",
          "shadow-(--shadow-block-sm)",
          "transition-[border-color,background-color,transform] duration-(--duration-fast)",
          "hover:-translate-y-px",
          "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
          "data-[state=open]:bg-card/90",
          isMaintaining
            ? "border-warning/50 hover:border-warning/70 text-warning"
            : isOnline
              ? "border-success/45 hover:border-success/65 text-accent-foreground"
              : isOffline
                ? "border-destructive/45 hover:border-destructive/65 text-destructive"
                : "border-border-strong hover:border-border-strong text-text-secondary",
          className,
        )}
      >
        {isMaintaining ? (
          <Loader2 className="size-3 animate-(--animate-block-spin)" />
        ) : (
          <StatusDot tone={tone} pulse={isOnline && !isSleeping} size="xs" />
        )}
        <span>{compactLabel}</span>
        {isStealth ? (
          <EyeOff className="size-3 text-text-faint" aria-hidden />
        ) : null}
        {isSleeping ? <Moon className="size-3 text-text-faint" aria-hidden /> : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {isMaintaining ? (
              <Loader2 className="size-3.5 animate-(--animate-block-spin) text-warning" />
            ) : (
              <StatusDot tone={tone} pulse={isOnline && !isSleeping} size="sm" />
            )}
            <p className="text-sm font-semibold text-foreground">
              {isMaintaining
                ? "Server updating"
                : isSleeping
                  ? "Server sleeping"
                : isOnline
                  ? "Server online"
                  : isOffline
                    ? "Server offline"
                    : "Checking…"}
            </p>
            {isStealth ? (
              <span className="inline-flex items-center gap-1 rounded-block border border-border-strong bg-subtle px-1.5 py-0.5 font-pixel text-2xs uppercase tracking-[0.12em] text-text-faint">
                <EyeOff className="size-3" aria-hidden />
                Hidden
              </span>
            ) : null}
            {isSleeping ? (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-block border border-primary/30 bg-primary/8 px-1.5 py-0.5 font-pixel text-2xs uppercase tracking-[0.12em] text-text-faint">
                <Moon className="size-3" aria-hidden />
                Auto-wake
              </span>
            ) : null}
          </div>
          {checkedAt ? (
            <span className="inline-flex items-center gap-1 text-2xs text-text-faint">
              <Clock className="size-3" />
              {checkedAt}
            </span>
          ) : null}
        </div>

        {isStealth ? (
          <p className="mt-3 rounded-block border border-border-strong bg-subtle/60 px-2.5 py-2 text-xs leading-relaxed text-text-secondary">
            Stealth mode is on, so the server isn&apos;t listed publicly and
            won&apos;t answer scanners. Beacon still tracks it over RCON, and
            members can join directly.
          </p>
        ) : null}

        {isSleeping ? (
          <p className="mt-3 rounded-block border border-primary/25 bg-primary/8 px-2.5 py-2 text-xs leading-relaxed text-text-secondary">
            The empty world is paused to save CPU and stop game time. Joining
            wakes it automatically.
          </p>
        ) : null}

        {maintenance ? (
          <MaintenanceCard
            maintenance={maintenance}
            offline={!isOnline}
            isAdmin={isAdmin}
          />
        ) : null}

        {status ? (
          isOnline ? (
            <dl className="mt-3 space-y-1.5 text-xs">
              <Row
                icon={<Activity className="size-3.5" />}
                label="Players"
                value={`${players.online ?? "?"} / ${players.max ?? "?"}`}
              />
              <Row
                icon={<Tag className="size-3.5" />}
                label="Version"
                value={version.name ?? "?"}
              />
              {status.latencyMs != null ? (
                <Row
                  icon={<Signal className="size-3.5" />}
                  label="Latency"
                  value={`${status.latencyMs} ms`}
                />
              ) : null}
              {status.motd ? (
                <Row
                  icon={<Server className="size-3.5" />}
                  label="MOTD"
                  value={status.motd}
                />
              ) : null}
              {showDiagnostics && status.diagnostics ? (
                <Row
                  icon={<Server className="size-3.5" />}
                  label="Endpoint"
                  value={`${status.diagnostics.host}:${status.diagnostics.port}`}
                  mono
                />
              ) : null}
            </dl>
          ) : maintenance ? null : (
            <p className="mt-3 rounded-block border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-xs leading-relaxed text-destructive">
              {status.error ?? "Server unreachable."}
            </p>
          )
        ) : (
          <p className="mt-3 text-xs text-text-faint">
            {failed ? "Last refresh failed. Retrying…" : "Polling status…"}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

interface MaintenanceCardProps {
  maintenance: ServerMaintenance;
  offline: boolean;
  isAdmin: boolean;
}

function MaintenanceCard({ maintenance, offline, isAdmin }: MaintenanceCardProps) {
  const pct =
    maintenance.progress != null
      ? Math.max(0, Math.min(100, Math.round(maintenance.progress * 100)))
      : null;
  const indeterminate = pct == null;

  return (
    <div className="mt-3 space-y-2 rounded-block border border-warning/35 bg-warning/8 px-2.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-warning">
          {maintenance.kindLabel}
        </p>
        {maintenance.phaseLabel ? (
          <span className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
            {maintenance.phaseLabel}
          </span>
        ) : null}
      </div>

      <div
        className="h-1.5 overflow-hidden rounded-[1px] bg-warning/15"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-label="Update progress"
      >
        <div
          className={cn(
            "h-full rounded-[1px] bg-warning",
            indeterminate
              ? "w-1/3 animate-(--animate-pixel-pulse)"
              : "transition-[width] duration-(--duration-base) ease-(--ease-standard)",
          )}
          style={indeterminate ? undefined : { width: `${pct}%` }}
        />
      </div>

      <p className="text-xs leading-relaxed text-text-secondary">
        {offline
          ? "The server is briefly offline while this finishes. It'll come back automatically — no need to refresh."
          : "An update is in progress. The server may restart shortly."}
      </p>

      {isAdmin ? (
        <Link
          href={`/admin/server/activity/${maintenance.operationId}`}
          className="inline-flex items-center gap-1 text-2xs font-semibold uppercase tracking-[0.12em] text-warning hover:underline"
        >
          View live progress
          <ExternalLink className="size-3" />
        </Link>
      ) : null}
    </div>
  );
}

interface RowProps {
  icon: React.ReactNode;
  label: string;
  value: string;
  mono?: boolean;
}

function Row({ icon, label, value, mono }: RowProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="inline-flex items-center gap-1.5 text-text-faint">
        {icon}
        {label}
      </dt>
      <dd
        className={cn(
          "min-w-0 truncate text-text-secondary",
          mono && "font-mono",
        )}
        title={value}
      >
        {value}
      </dd>
    </div>
  );
}

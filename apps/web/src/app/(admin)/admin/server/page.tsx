import Link from "next/link";
import { inArray } from "drizzle-orm";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  RotateCw,
  Server,
} from "lucide-react";

import { user as userTable } from "@beacon/shared/db";
import { loaderRuntime, resolveEffectiveLoader } from "@beacon/shared/server-loader";
import { db } from "@/db/client";
import { managedSection } from "@/components/managed-in-git-notice";
import { requireAdmin } from "@/lib/auth-guards";
import {
  listRecentOperations,
  readRunningOperation,
  type Operation,
} from "@/lib/operations";
import { getMinecraftStatus } from "@/lib/server-status";
import { PageHeader } from "@/components/app-chrome";
import { Badge } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { StatusDot } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";
import { rpc, RpcError } from "@/lib/rpc";

import { LifecycleActionButton } from "./lifecycle-action-button";
import { VersionCard, type VersionCardModel } from "./version-card";

export const dynamic = "force-dynamic";

const HISTORY_LIMIT = 25;

export default async function ServerActivityPage() {
  const me = await requireAdmin();

  const [status, running, history, managedEnv] = await Promise.all([
    getMinecraftStatus(),
    Promise.resolve(readRunningOperation()),
    Promise.resolve(listRecentOperations({ limit: HISTORY_LIMIT })),
    loadManagedEnv(me.session.user.id),
  ]);

  const loader = resolveEffectiveLoader(managedEnv.overrides, managedEnv.containerEnv);
  const fixedVersion = loaderRuntime(loader).fixedMinecraftVersion;
  const versionModel: VersionCardModel = {
    readOnly: !!managedSection("loadouts"),
    containerVersion: managedEnv.containerEnv["VERSION"] ?? null,
    managedVersion: managedEnv.overrides["VERSION"] ?? null,
    containerAvailable: managedEnv.containerAvailable,
    reportedVersion: status.status === "online" ? status.version.name : null,
    operationInFlight: running !== null,
    fixedVersion: fixedVersion ? { loaderLabel: loader.label, version: fixedVersion } : null,
  };

  const actorIds = Array.from(
    new Set(
      history
        .map((h) => h.requestedByUserId)
        .filter((v): v is string => Boolean(v)),
    ),
  );
  const actors: Record<string, string> = {};
  if (actorIds.length > 0) {
    const rows = db
      .select({ id: userTable.id, name: userTable.name })
      .from(userTable)
      .where(inArray(userTable.id, actorIds))
      .all();
    for (const row of rows) actors[row.id] = row.name;
  }

  const operationDisabled = running
    ? `An operation is already running (${prettyKind(running.kind)})`
    : null;
  const isServerOnline = status.status === "online";
  const powerAction: "start" | "stop" = isServerOnline ? "stop" : "start";
  const powerDisabled = operationDisabled;
  const restartDisabled =
    operationDisabled ??
    (!isServerOnline
      ? "Server is offline: use Power on to start it"
      : null);

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Server className="size-3.5" /> Server
          </>
        }
        title="Activity"
        description="Start, stop, and restart the Minecraft container. Operations stream live progress so the dashboard never goes blind during a bounce."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <LifecycleActionButton
              action={powerAction}
              disabledReason={powerDisabled}
              label={powerAction === "start" ? "Power on" : "Power off"}
            />
            <LifecycleActionButton
              action="restart"
              disabledReason={restartDisabled}
              label="Restart"
            />
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.1fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Activity className="size-4 text-text-faint" /> Live state
            </CardTitle>
            <CardDescription>
              Snapshot of the Minecraft container as the dashboard last saw it.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-block border border-border-strong bg-muted/30 p-3 shadow-(--shadow-block-sm)">
              <div className="min-w-0">
                <div className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
                  Server
                </div>
                <div className="mt-1 inline-flex items-center gap-2 text-foreground">
                  <StatusDot
                    tone={status.status === "online" ? "online" : "offline"}
                    pulse={status.status === "online"}
                  />
                  <span className="font-display text-lg capitalize">
                    {status.status}
                  </span>
                </div>
                <div className="mt-0.5 truncate font-mono text-2xs text-text-faint">
                  {status.status === "online"
                    ? `${status.version.name ?? "?"} · ${status.players.online}/${status.players.max ?? "?"} players`
                    : (status.error ?? "RPC unreachable")}
                </div>
              </div>
              {status.latencyMs != null ? (
                <Badge tone="muted">{status.latencyMs}ms</Badge>
              ) : null}
            </div>

            <div className="rounded-block border border-border-strong bg-muted/30 p-3 shadow-(--shadow-block-sm)">
              <div className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
                Now running
              </div>
              {running ? (
                <Link
                  href={`/admin/server/activity/${running.id}`}
                  className="mt-2 flex items-center justify-between gap-3 text-foreground hover:underline"
                >
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="size-4 animate-(--animate-block-spin) text-primary" />
                    <span className="font-display">
                      {prettyKind(running.kind)}
                    </span>
                    {running.phase ? (
                      <span className="font-mono text-2xs uppercase tracking-[0.18em] text-text-faint">
                        {running.phase}
                      </span>
                    ) : null}
                  </span>
                  <ArrowRight className="size-4 text-text-faint" />
                </Link>
              ) : (
                <p className="mt-2 text-sm text-text-muted">
                  No lifecycle operation in flight. Last run shown below.
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <RotateCw className="size-4 text-text-faint" /> Restart guidance
            </CardTitle>
            <CardDescription>
              What to expect when bouncing the container.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm text-text-secondary">
              <li className="flex gap-2">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
                Players are disconnected and reconnect once the server is back.
              </li>
              <li className="flex gap-2">
                <Clock className="mt-0.5 size-4 shrink-0 text-warning" />
                Paper boot takes 30–90s. The operation page streams every phase.
              </li>
              <li className="flex gap-2">
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                If the healthcheck or server verification fails, the last 50 lines of
                container output are captured for diagnosis.
              </li>
            </ul>
          </CardContent>
        </Card>
      </div>

      <div className="mt-6">
        <VersionCard model={versionModel} />
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>History</CardTitle>
          <CardDescription>
            Last {HISTORY_LIMIT} lifecycle operations, newest first.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <EmptyState
              icon={<Server />}
              title="No lifecycle operations yet"
              description="Restarts and other operations will appear here as you run them."
            />
          ) : (
            <ul className="divide-y divide-border/60">
              {history.map((op) => (
                <HistoryRow
                  key={op.id}
                  op={op}
                  actorName={
                    op.requestedByUserId ? actors[op.requestedByUserId] : null
                  }
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function HistoryRow({
  op,
  actorName,
}: {
  op: Operation;
  actorName: string | null | undefined;
}) {
  return (
    <li>
      <Link
        href={`/admin/server/activity/${op.id}`}
        className="group flex items-center gap-3 py-3 transition-colors hover:bg-secondary/20"
      >
        <span
          className={cn(
            "grid size-9 place-items-center rounded-block border border-border-strong shadow-(--shadow-block-sm)",
            statusBg(op.status),
          )}
          aria-hidden
        >
          {statusIcon(op.status)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-display text-foreground">
              {prettyKind(op.kind)}
            </span>
            <Badge tone={statusTone(op.status)} size="sm">
              {op.status}
            </Badge>
            {op.phase && op.status !== "succeeded" ? (
              <span className="font-mono text-2xs uppercase tracking-[0.16em] text-text-faint">
                {op.phase}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-text-faint">
            <span className="font-mono">
              {op.createdAt.toISOString().slice(0, 19).replace("T", " ")} UTC
            </span>
            {actorName ? <span>by {actorName}</span> : null}
            {op.startedAt && op.endedAt ? (
              <span className="font-mono">
                {formatDurationMs(
                  op.endedAt.getTime() - op.startedAt.getTime(),
                )}
              </span>
            ) : null}
          </div>
          {op.status === "failed" && op.errorMessage ? (
            <p className="mt-1 truncate text-xs text-destructive">
              {op.errorMessage}
            </p>
          ) : null}
        </div>
        <ArrowRight className="size-4 shrink-0 text-text-faint transition-transform group-hover:translate-x-0.5" />
      </Link>
    </li>
  );
}

function statusBg(status: Operation["status"]): string {
  switch (status) {
    case "succeeded":
      return "bg-success/15 text-success";
    case "failed":
      return "bg-destructive/15 text-destructive";
    case "running":
      return "bg-primary/15 text-primary";
    case "queued":
    default:
      return "bg-muted/40 text-text-faint";
  }
}

function statusIcon(status: Operation["status"]): React.ReactNode {
  switch (status) {
    case "succeeded":
      return <CheckCircle2 className="size-4" />;
    case "failed":
      return <AlertCircle className="size-4" />;
    case "running":
      return <Loader2 className="size-4 animate-(--animate-block-spin)" />;
    case "queued":
    default:
      return <Clock className="size-4" />;
  }
}

function statusTone(status: Operation["status"]) {
  switch (status) {
    case "succeeded":
      return "success" as const;
    case "failed":
      return "danger" as const;
    case "running":
      return "primary" as const;
    case "queued":
    default:
      return "muted" as const;
  }
}

function prettyKind(kind: string): string {
  if (kind === "lifecycle.restart") return "Restart";
  if (kind === "lifecycle.stop") return "Stop";
  if (kind === "lifecycle.start") return "Start";
  if (kind === "lifecycle.recreate") return "Recreate";
  if (kind === "snapshot.create") return "Snapshot";
  if (kind === "snapshot.restore") return "Restore";
  if (kind === "mods.apply") return "Mod apply";
  if (kind === "loader.switch") return "Loader switch";
  if (kind === "worlds.activate") return "World switch";
  if (kind === "loadout.activate") return "Loadout activate";
  return kind;
}

function formatDurationMs(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

async function loadManagedEnv(actingUserId: string): Promise<{
  overrides: Record<string, string>;
  containerEnv: Record<string, string>;
  containerAvailable: boolean;
}> {
  try {
    return await rpc.call(
      "system.managedEnv",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] system.managedEnv failed:", msg);
    return { overrides: {}, containerEnv: {}, containerAvailable: false };
  }
}

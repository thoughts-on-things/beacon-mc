import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import {
  ArrowLeft,
  Calendar,
  Hash,
  RotateCw,
  Terminal,
  User,
} from "lucide-react";

import { user as userTable } from "@beacon/shared/db";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/auth-guards";
import {
  readOperation,
  readOperationLog,
  type Operation,
  type OperationLogEntry,
} from "@/lib/operations";
import { PageHeader } from "@/components/app-chrome";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";

import { LifecycleStream } from "./lifecycle-stream";
import type { StreamLog, StreamOperation } from "./lifecycle-stream";

export const dynamic = "force-dynamic";

interface DetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function ActivityDetailPage({ params }: DetailPageProps) {
  await requireAdmin();
  const { id } = await params;

  const op = readOperation(id);
  if (!op) notFound();

  // Generous ceiling: a boot now forwards the Minecraft server's own logs
  // (capped at a few hundred lines) on top of Beacon's orchestration lines.
  // For a finished operation the client doesn't open the SSE backfill, so the
  // first read must cover the whole log or the tail ("Done!", RCON ok) is lost.
  const log = readOperationLog(id, { limit: 1000 });
  const requester = op.requestedByUserId
    ? db
        .select({ name: userTable.name })
        .from(userTable)
        .where(eq(userTable.id, op.requestedByUserId))
        .limit(1)
        .all()[0] ?? null
    : null;

  const argsReason = parseReason(op.argsJson);
  // Snapshot operations link back to the snapshot library; everything else
  // returns to the activity log.
  const backHref = op.kind.startsWith("snapshot.")
    ? "/admin/snapshots"
    : "/admin/server";
  const backLabel = op.kind.startsWith("snapshot.")
    ? "Back to snapshots"
    : "Back to activity";

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Terminal className="size-3.5" /> Operation
          </>
        }
        title={prettyOpKind(op.kind)}
        description={
          argsReason
            ? `Reason: ${argsReason}`
            : "Live progress for this operation. Phases stream in real time; the log pane stays sticky-to-bottom."
        }
        actions={
          <Button asChild variant="ghost" size="sm">
            <Link href={backHref}>
              <ArrowLeft />
              {backLabel}
            </Link>
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="inline-flex items-center gap-2">
                <RotateCw className="size-4 text-text-faint" /> Progress
              </CardTitle>
              <CardDescription>
                {op.status === "running"
                  ? "Streaming live from sqlite — the Minecraft server's own boot logs stream in while the container starts. Refreshing this tab resumes from the last log entry."
                  : op.status === "queued"
                    ? "Queued: waiting for the executor to pick it up."
                    : op.status === "succeeded"
                      ? "Completed."
                      : op.status === "canceled"
                        ? "Canceled before the disruptive phase."
                        : "Failed: see error and tail for diagnosis."}
              </CardDescription>
            </div>
            <Badge
              tone={statusTone(op.status)}
              className="self-start sm:self-auto"
            >
              {op.status}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <LifecycleStream
            initialOperation={toStreamOp(op)}
            initialLog={log.map(toStreamLog)}
          />
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Row
              icon={<Hash />}
              label="Operation ID"
              value={
                <span className="break-all font-mono text-2xs">{op.id}</span>
              }
            />
            <Row
              icon={<User />}
              label="Requested by"
              value={requester?.name ?? "—"}
            />
            <Row
              icon={<Calendar />}
              label="Created"
              value={formatAbsolute(op.createdAt)}
            />
            <Row
              icon={<Calendar />}
              label="Ended"
              value={op.endedAt ? formatAbsolute(op.endedAt) : "—"}
            />
          </dl>
        </CardContent>
      </Card>
    </section>
  );
}

function toStreamOp(op: Operation): StreamOperation {
  return {
    id: op.id,
    kind: op.kind,
    status: op.status,
    phase: op.phase,
    progress: op.progress,
    errorMessage: op.errorMessage,
    argsJson: op.argsJson,
    createdAt: op.createdAt.getTime(),
    startedAt: op.startedAt?.getTime() ?? null,
    endedAt: op.endedAt?.getTime() ?? null,
  };
}

function toStreamLog(entry: OperationLogEntry): StreamLog {
  return {
    id: entry.id,
    seq: entry.seq,
    ts: entry.ts.getTime(),
    level: entry.level,
    message: entry.message,
    phase: entry.phase,
  };
}

function Row({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="rounded-block border border-border-strong bg-muted/30 p-3 shadow-(--shadow-block-sm)">
      <dt className="inline-flex items-center gap-1.5 font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint [&_svg]:size-3.5">
        {icon}
        {label}
      </dt>
      <dd className="mt-1 text-sm text-foreground">{value}</dd>
    </div>
  );
}

function parseReason(argsJson: string | null): string | null {
  if (!argsJson) return null;
  try {
    const parsed = JSON.parse(argsJson) as { reason?: unknown };
    if (typeof parsed?.reason === "string" && parsed.reason.trim()) {
      return parsed.reason;
    }
    return null;
  } catch {
    return null;
  }
}

function statusTone(status: Operation["status"]) {
  switch (status) {
    case "succeeded":
      return "success" as const;
    case "failed":
      return "danger" as const;
    case "canceled":
      return "warning" as const;
    case "running":
      return "primary" as const;
    case "queued":
    default:
      return "muted" as const;
  }
}

function formatAbsolute(d: Date): string {
  return d.toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

function prettyOpKind(kind: string): string {
  if (kind === "lifecycle.restart") return "Restart Minecraft";
  if (kind === "lifecycle.stop") return "Stop Minecraft";
  if (kind === "lifecycle.start") return "Start Minecraft";
  if (kind === "lifecycle.recreate") return "Recreate Minecraft container";
  if (kind === "snapshot.create") return "Take a snapshot";
  if (kind === "snapshot.restore") return "Restore snapshot";
  if (kind === "mods.apply") return "Apply server mods";
  if (kind === "loader.switch") return "Switch server loader";
  if (kind === "worlds.activate") return "Activate world";
  if (kind === "loadout.activate") return "Activate loadout";
  return kind;
}

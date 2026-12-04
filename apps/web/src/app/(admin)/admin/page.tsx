import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import {
  Activity,
  Database,
  HardDrive,
  LayoutDashboard,
  ScrollText,
  Server,
  ShieldAlert,
  Users,
} from "lucide-react";

import { cookies } from "next/headers";

import { auditLog, user, userProfile } from "@beacon/shared/db";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/auth-guards";
import { isAtlasAuthConfigured } from "@/lib/atlas-auth";
import { getAtlasListing } from "@/lib/atlas-listing";
import {
  AtlasInviteBanner,
  ATLAS_INVITE_COOKIE,
} from "@/components/atlas-invite-banner";
import { getMinecraftStatus } from "@/lib/server-status";
import { getServerPresence } from "@/lib/presence";
import { rpc, RpcError } from "@/lib/rpc";
import { PageHeader } from "@/components/app-chrome";
import { CardLink } from "@/components/ui/card-link";
import { Badge } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { StatusDot } from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

const RECENT_AUDIT_LIMIT = 8;

export default async function AdminOverviewPage() {
  const me = await requireAdmin();

  const [status, presence, pending, recentAudit, disk] = await Promise.all([
    getMinecraftStatus(),
    getServerPresence(),
    loadPendingApprovals(),
    loadRecentAudit(),
    loadDiskUsage(me.session.user.id),
  ]);

  const onlineCount = presence.online.length;
  const maxPlayers = status.players.max ?? null;
  const totalDisk =
    (disk.data.sizeBytes ?? 0) + (disk.backups.sizeBytes ?? 0) || null;

  // Invite the operator onto the Atlas until their listing is actually live
  // (locally enabled AND registered for auth). Dismissible here: the cookie
  // keeps it gone once waved off.
  const atlasListing = getAtlasListing();
  const isOnAtlas = atlasListing.enabled && isAtlasAuthConfigured();
  const showAtlasInvite =
    !isOnAtlas &&
    (await cookies()).get(ATLAS_INVITE_COOKIE)?.value !== "1";

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <LayoutDashboard className="size-3.5" /> Admin
          </>
        }
        title="Overview"
        description="Server health, online players, pending approvals, disk, and recent admin activity at a glance."
      />

      {showAtlasInvite ? <AtlasInviteBanner dismissible /> : null}

      <section
        className={cn(
          "relative overflow-hidden rounded-lg border border-border-strong bg-border-strong shadow-(--shadow-block-md)",
          "before:pointer-events-none before:absolute before:inset-0 before:z-10 before:rounded-lg before:shadow-(--shadow-bevel)",
        )}
      >
        <div className="grid grid-cols-1 gap-px sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          icon={<Server />}
          label="Server"
          value={
            <span className="inline-flex items-center gap-2">
              <StatusDot
                tone={status.status === "online" ? "online" : "offline"}
              />
              <span className="capitalize">{status.status}</span>
            </span>
          }
          hint={
            status.status === "online"
              ? `${status.version.name ?? "—"} · ${
                  status.latencyMs != null ? `${status.latencyMs}ms` : "—"
                }`
              : (status.error ?? "RPC unreachable")
          }
        />
        <StatTile
          icon={<Users />}
          label="Online"
          value={
            <span className="font-mono">
              {onlineCount}
              {maxPlayers != null ? (
                <span className="text-text-faint"> / {maxPlayers}</span>
              ) : null}
            </span>
          }
          hint={
            onlineCount === 0
              ? "No one online right now"
              : presence.online
                  .slice(0, 3)
                  .map((p) => p.mcUsername)
                  .join(", ") + (onlineCount > 3 ? ` +${onlineCount - 3}` : "")
          }
        />
        <StatTile
          icon={<ShieldAlert />}
          label="Pending approvals"
          value={
            <span className="font-mono">
              {pending.length}
              <span className="text-text-faint"> waiting</span>
            </span>
          }
          hint={
            pending.length === 0
              ? "Everyone's approved"
              : pending
                  .slice(0, 2)
                  .map((p) => p.name)
                  .join(", ") +
                (pending.length > 2 ? ` +${pending.length - 2}` : "")
          }
          tone={pending.length > 0 ? "warning" : undefined}
          href={pending.length > 0 ? "/admin/people" : undefined}
        />
        <StatTile
          icon={<HardDrive />}
          label="Disk"
          value={
            <span className="font-mono">
              {totalDisk != null ? formatBytes(totalDisk) : "—"}
            </span>
          }
          hint={
            totalDisk != null
              ? `${formatBytes(disk.data.sizeBytes ?? 0)} world · ${formatBytes(
                  disk.backups.sizeBytes ?? 0,
                )} backups`
              : "Path not configured"
          }
        />
        </div>
      </section>

      <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-[1.1fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Database className="size-4 text-text-faint" /> Storage
            </CardTitle>
            <CardDescription>
              World data and backup snapshots on disk.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <DiskRow
              label="World data"
              path={disk.data.path}
              sizeBytes={disk.data.sizeBytes}
              available={disk.data.available}
              computedAt={disk.data.computedAt}
            />
            <Link
              href="/admin/snapshots"
              className="block rounded-block transition-transform duration-(--duration-fast) hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <DiskRow
                label="Backups"
                path={disk.backups.path}
                sizeBytes={disk.backups.sizeBytes}
                available={disk.backups.available}
                computedAt={disk.backups.computedAt}
                extra={
                  disk.backups.fileCount != null && disk.backups.fileCount > 0
                    ? `${disk.backups.fileCount} file${disk.backups.fileCount === 1 ? "" : "s"}${
                        disk.backups.latestAt
                          ? ` · newest ${formatRelative(new Date(disk.backups.latestAt))}`
                          : ""
                      }`
                    : disk.backups.available
                      ? "Manage snapshots"
                      : null
                }
              />
            </Link>
            <p className="pt-1 font-mono text-2xs text-text-faint">
              Snapshots refreshed every 60s.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Activity className="size-4 text-text-faint" /> Recent admin
              activity
            </CardTitle>
            <CardDescription>
              Last {RECENT_AUDIT_LIMIT} privileged operations.
            </CardDescription>
            <CardAction>
              <CardLink href="/admin/audit">Full log</CardLink>
            </CardAction>
          </CardHeader>
          <CardContent>
            {recentAudit.length === 0 ? (
              <EmptyState
                icon={<ScrollText />}
                title="No admin actions yet"
                description="Approvals, invite changes, and RPC verbs will show up here."
              />
            ) : (
              <ul className="divide-y divide-border/60">
                {recentAudit.map((row) => (
                  <li
                    key={row.id}
                    className="flex items-center gap-3 py-2.5 text-sm"
                  >
                    <Badge
                      tone={row.resultStatus === "ok" ? "success" : "danger"}
                      size="sm"
                    >
                      {row.resultStatus}
                    </Badge>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="truncate font-mono text-xs text-text-secondary">
                          {row.verb}
                        </span>
                        <span className="truncate text-2xs text-text-faint">
                          {row.actorName ?? "—"}
                        </span>
                      </div>
                      {row.resultSummary ? (
                        <p className="mt-0.5 truncate text-xs text-text-muted">
                          {row.resultSummary}
                        </p>
                      ) : null}
                    </div>
                    <span className="whitespace-nowrap font-mono text-2xs text-text-faint">
                      {formatRelative(new Date(row.ts))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

    </section>
  );
}

type DiskUsage = {
  data: {
    path: string | null;
    sizeBytes: number | null;
    available: boolean;
    computedAt: number;
  };
  backups: {
    path: string | null;
    sizeBytes: number | null;
    fileCount: number | null;
    latestAt: number | null;
    available: boolean;
    computedAt: number;
  };
};

async function loadDiskUsage(actingUserId: string): Promise<DiskUsage> {
  const now = Date.now();
  try {
    return await rpc.call(
      "system.diskUsage",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    // Surface "RPC unavailable" as null tiles; never crash the dashboard.
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] system.diskUsage failed:", msg);
    return {
      data: { path: null, sizeBytes: null, available: false, computedAt: now },
      backups: {
        path: null,
        sizeBytes: null,
        fileCount: null,
        latestAt: null,
        available: false,
        computedAt: now,
      },
    };
  }
}

function loadPendingApprovals() {
  return Promise.resolve(
    db
      .select({
        userId: user.id,
        name: user.name,
        mcUsername: userProfile.mcUsername,
      })
      .from(userProfile)
      .innerJoin(user, eq(user.id, userProfile.userId))
      .where(eq(userProfile.status, "pending"))
      .orderBy(desc(user.createdAt))
      .limit(20)
      .all(),
  );
}

function loadRecentAudit() {
  return Promise.resolve(
    db
      .select({
        id: auditLog.id,
        ts: auditLog.ts,
        verb: auditLog.verb,
        resultStatus: auditLog.resultStatus,
        resultSummary: auditLog.resultSummary,
        actorName: user.name,
      })
      .from(auditLog)
      .leftJoin(user, eq(user.id, auditLog.actorUserId))
      .orderBy(desc(auditLog.ts))
      .limit(RECENT_AUDIT_LIMIT)
      .all(),
  );
}

interface StatTileProps {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: "warning";
  href?: string;
}

// One cell of the header stat strip. Cells sit in a shared hairline grid
// (matching the home KPI strip); a `href` makes the whole cell a link and a
// warning tone tints the icon slot.
function StatTile({ icon, label, value, hint, tone, href }: StatTileProps) {
  const inner = (
    <div
      className={cn(
        "flex h-full items-start gap-3 bg-card px-4 py-3.5",
        "transition-colors duration-(--duration-fast)",
        href &&
          "hover:bg-[color-mix(in_oklab,var(--color-card)_88%,var(--color-secondary))]",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-block border shadow-(--shadow-block-sm) [&_svg]:size-4",
          tone === "warning"
            ? "border-warning/45 bg-warning/12 text-warning"
            : "border-border-strong bg-muted/40 text-text-muted",
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "truncate font-pixel text-2xs font-semibold uppercase tracking-[0.16em]",
            tone === "warning" ? "text-warning" : "text-text-faint",
          )}
        >
          {label}
        </div>
        <div className="mt-1 font-display text-xl leading-none text-foreground">
          {value}
        </div>
        {hint ? (
          <p className="mt-1.5 truncate text-xs text-text-muted">{hint}</p>
        ) : null}
      </div>
    </div>
  );
  if (!href) return inner;
  return (
    <Link
      href={href}
      className="block h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {inner}
    </Link>
  );
}

function DiskRow({
  label,
  path,
  sizeBytes,
  available,
  computedAt,
  extra,
}: {
  label: string;
  path: string | null;
  sizeBytes: number | null;
  available: boolean;
  computedAt: number;
  extra?: string | null;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-block border border-border-strong bg-muted/30 p-3 shadow-(--shadow-block-sm)">
      <div className="min-w-0">
        <div className="font-pixel text-xs uppercase tracking-[0.16em] text-text-secondary">
          {label}
        </div>
        <div className="mt-0.5 truncate font-mono text-2xs text-text-faint">
          {path ?? "not configured"}
        </div>
        {extra ? (
          <div className="mt-0.5 truncate text-2xs text-text-muted">{extra}</div>
        ) : null}
      </div>
      <div className="shrink-0 text-right">
        <div className="font-mono text-lg text-foreground">
          {available && sizeBytes != null ? formatBytes(sizeBytes) : "—"}
        </div>
        <div className="font-mono text-2xs text-text-faint">
          {available ? formatRelative(new Date(computedAt)) : "unavailable"}
        </div>
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function formatRelative(date: Date): string {
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "just now";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

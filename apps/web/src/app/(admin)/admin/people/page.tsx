import type { ReactNode } from "react";
import { eq } from "drizzle-orm";
import {
  Check,
  Clock3,
  Crown,
  Gavel,
  RefreshCw,
  ShieldCheck,
  ShieldX,
  UserCheck,
  Users,
} from "lucide-react";

import {
  scheduledJobs,
  user,
  userProfile,
  type McOpSyncStatus,
  type McSyncStatus,
} from "@beacon/shared/db";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/auth-guards";
import { reconcileAllowlist } from "@/lib/actions/people";
import { rpc, RpcError } from "@/lib/rpc";
import { PageHeader } from "@/components/app-chrome";
import { PeopleRowActions } from "./people-row-actions";
import { Badge, type BadgeProps } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import {
  Table,
  TableScroll,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

type WhitelistView =
  | { available: true; names: string[] }
  | { available: false; error: string };

export default async function PeoplePage() {
  const me = await requireAdmin();

  const rows = db
    .select({
      userId: user.id,
      name: user.name,
      role: userProfile.role,
      status: userProfile.status,
      mcUsername: userProfile.mcUsername,
      mcUuid: userProfile.mcUuid,
      mcEdition: userProfile.mcEdition,
      mcSyncStatus: userProfile.mcSyncStatus,
      mcSyncDetail: userProfile.mcSyncDetail,
      mcOpOptOut: userProfile.mcOpOptOut,
      mcOpSyncStatus: userProfile.mcOpSyncStatus,
      createdAt: user.createdAt,
    })
    .from(user)
    .leftJoin(userProfile, eq(userProfile.userId, user.id))
    .all();
  const sortedRows = [...rows].sort((a, b) => {
    const rank = (row: (typeof rows)[number]) => {
      const status = row.status ?? "pending";
      const role = row.role ?? "player";
      if (status === "pending") return 0;
      if (status === "approved" && role === "admin") return 1;
      if (status === "approved") return 2;
      return 3;
    };
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });
  const approvedAdminCount = rows.filter(
    (r) => r.role === "admin" && r.status === "approved",
  ).length;
  const approvedCount = rows.filter((r) => r.status === "approved").length;
  const pendingCount = rows.filter((r) => r.status === "pending").length;
  const revokedCount = rows.filter((r) => r.status === "revoked").length;
  const canRemoveAdmin = approvedAdminCount > 1;

  const whitelist = await loadWhitelistView(me.session.user.id);
  // Names the reconciler has given up on: no matching Minecraft account. Under
  // Minecraft login this should be rare; the repair path is a fresh sign-in.
  const invalidUsers = rows.filter(
    (r) =>
      r.status === "approved" &&
      r.mcUsername &&
      r.mcSyncStatus === "invalid",
  );
  const lastSync = db
    .select({ lastRunAt: scheduledJobs.lastRunAt, lastStatus: scheduledJobs.lastStatus })
    .from(scheduledJobs)
    .where(eq(scheduledJobs.id, "allowlist_reconcile"))
    .limit(1)
    .all()[0];

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Users className="size-3.5" /> Admin
          </>
        }
        title="People"
        description="Approve players, delegate admin access, and revoke access when needed. Approved players are added to the Minecraft server automatically."
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <PeopleStatCard
          icon={<Crown />}
          label="Admins"
          value={approvedAdminCount}
          detail={canRemoveAdmin ? "Admin access can be delegated." : "Keep at least one admin."}
          tone="primary"
        />
        <PeopleStatCard
          icon={<UserCheck />}
          label="Approved"
          value={approvedCount}
          detail="Allowed into the web app and server."
          tone="success"
        />
        <PeopleStatCard
          icon={<Clock3 />}
          label="Pending"
          value={pendingCount}
          detail="Waiting for an admin decision."
          tone="warning"
        />
        <PeopleStatCard
          icon={<ShieldX />}
          label="Revoked"
          value={revokedCount}
          detail="Removed from Beacon access."
          tone="danger"
        />
      </div>

      <WhitelistCard
        whitelist={whitelist}
        invalidUsers={invalidUsers.map((u) => ({
          mcUsername: u.mcUsername as string,
          detail: u.mcSyncDetail,
        }))}
        lastSync={lastSync ?? null}
      />

      {rows.length === 0 ? (
        <EmptyState
          icon={<Users />}
          title="No people yet"
          description="Once a player redeems an invite, they'll show up here for approval."
        />
      ) : (
        <TableScroll>
          <Table className="min-w-[44rem]">
            <THead>
              <TR>
                <TH>Player</TH>
                <TH>Minecraft</TH>
                <TH>Role</TH>
                <TH>Status</TH>
                <TH className="text-right">Actions</TH>
              </TR>
            </THead>
            <TBody>
              {sortedRows.map((r) => {
                const role = r.role ?? "player";
                const status = r.status ?? "pending";
                const hasVerifiedMinecraftIdentity = Boolean(
                  r.mcUsername && r.mcUuid,
                );
                return (
                  <TR key={r.userId}>
                    <TD className="font-medium text-foreground">{r.name}</TD>
                    <TD>
                      {r.mcUsername ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="font-mono text-sm">
                            {r.mcUsername}
                          </span>
                          {r.mcEdition === "bedrock" ? (
                            <Badge tone="muted" size="sm" title="Plays on Bedrock Edition through crossplay">
                              Bedrock
                            </Badge>
                          ) : null}
                          {status === "approved" ? (
                            <SyncStatusBadge
                              status={r.mcSyncStatus ?? "pending"}
                              detail={r.mcSyncDetail}
                            />
                          ) : null}
                          {status === "approved" && role === "admin" ? (
                            <OpBadge
                              optOut={r.mcOpOptOut ?? false}
                              status={r.mcOpSyncStatus ?? "pending"}
                            />
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-text-faint">—</span>
                      )}
                    </TD>
                    <TD>
                      <Badge tone={role === "admin" ? "primary" : "muted"}>
                        {role === "admin" ? (
                          <>
                            <Crown className="size-3" /> admin
                          </>
                        ) : (
                          role
                        )}
                      </Badge>
                    </TD>
                    <TD>
                      <StatusBadge status={status} />
                    </TD>
                    <TD>
                      <PeopleRowActions
                        userId={r.userId}
                        name={r.name}
                        role={role}
                        status={status}
                        hasVerifiedMinecraftIdentity={hasVerifiedMinecraftIdentity}
                        isCurrentUser={r.userId === me.session.user.id}
                        canRemoveAdmin={canRemoveAdmin}
                        mcOpOptOut={r.mcOpOptOut ?? false}
                      />
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableScroll>
      )}
    </section>
  );
}

function PeopleStatCard({
  icon,
  label,
  value,
  detail,
  tone,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  detail: string;
  tone: BadgeProps["tone"];
}) {
  return (
    <Card>
      <CardContent className="flex items-start justify-between gap-3 p-4">
        <div>
          <p className="font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-text-faint">
            {label}
          </p>
          <p className="mt-1 font-display text-3xl font-semibold leading-none text-foreground">
            {value}
          </p>
          <p className="mt-2 text-xs text-text-muted">{detail}</p>
        </div>
        <Badge tone={tone} className="shrink-0">
          {icon}
        </Badge>
      </CardContent>
    </Card>
  );
}

async function loadWhitelistView(actingUserId: string): Promise<WhitelistView> {
  try {
    const result = await rpc.call(
      "allowlist.list",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
    return { available: true, names: result.names };
  } catch (err) {
    const message =
      err instanceof RpcError
        ? `${err.code}: ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { available: false, error: message };
  }
}

function WhitelistCard({
  whitelist,
  invalidUsers,
  lastSync,
}: {
  whitelist: WhitelistView;
  invalidUsers: { mcUsername: string; detail: string | null }[];
  lastSync: { lastRunAt: Date | null; lastStatus: string | null } | null;
}) {
  const syncedNote = lastSync?.lastRunAt
    ? `Last synced ${timeAgo(lastSync.lastRunAt)}.`
    : "Syncing runs automatically every couple of minutes.";

  return (
    <Card className="mb-6">
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck aria-hidden className="size-4 text-text-faint" />
              Server allowlist
            </CardTitle>
            <CardDescription>
              Managed automatically. Approved players are added to the Minecraft
              server and removed when revoked — you don&apos;t need to sync by
              hand. {syncedNote}
            </CardDescription>
          </div>
          <form
            action={async () => {
              "use server";
              await reconcileAllowlist();
            }}
          >
            <Button type="submit" variant="secondary" size="sm">
              <RefreshCw />
              Re-sync now
            </Button>
          </form>
        </div>
      </CardHeader>
      <CardContent>
        {invalidUsers.length > 0 ? (
          <div className="rounded-block border border-destructive/45 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <p className="flex items-center gap-1.5 font-medium">
              <ShieldX aria-hidden className="size-4" />
              {invalidUsers.length} player
              {invalidUsers.length === 1 ? "" : "s"} couldn&apos;t be matched to
              a Minecraft account
            </p>
            <p className="mt-1 text-destructive/90">
              Ask {invalidUsers.length === 1 ? "this player" : "these players"}{" "}
              to sign in with Minecraft again:{" "}
              {invalidUsers.map((u) => u.mcUsername).join(", ")}. Everything else
              syncs on its own.
            </p>
          </div>
        ) : !whitelist.available ? (
          <p className="rounded-block border border-warning/45 bg-warning/10 px-3 py-2 text-sm text-warning">
            The Minecraft server isn&apos;t reachable right now, so the allowlist
            will sync once it&apos;s back. ({whitelist.error})
          </p>
        ) : (
          <p className="text-sm text-text-secondary">
            In sync. {whitelist.names.length} name
            {whitelist.names.length === 1 ? "" : "s"} on the server allowlist.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// Reconciler-owned per-user state. The reconciler is the source of truth for
// what the server actually accepts, so these badges never lie about it.
function SyncStatusBadge({
  status,
  detail,
}: {
  status: McSyncStatus;
  detail: string | null;
}) {
  if (status === "synced") {
    return (
      <Badge tone="success" size="sm">
        <Check className="size-3" /> on allowlist
      </Badge>
    );
  }
  if (status === "invalid") {
    return (
      <Badge tone="danger" size="sm" title={detail ?? undefined}>
        <ShieldX className="size-3" /> account not found
      </Badge>
    );
  }
  return (
    <Badge tone="muted" size="sm">
      <RefreshCw className="size-3" /> syncing
    </Badge>
  );
}

// Operator (in-game op) state for an admin. Reconciler-owned, like the
// allowlist sync badge, so it never claims "operator" before the server
// confirms the op. Admins are operators by default; an explicit opt-out reads
// as a quiet "not op".
function OpBadge({
  optOut,
  status,
}: {
  optOut: boolean;
  status: McOpSyncStatus;
}) {
  if (optOut) {
    return (
      <Badge tone="muted" size="sm" title="This admin opted out of in-game op.">
        <Gavel className="size-3" /> not op
      </Badge>
    );
  }
  if (status === "synced") {
    return (
      <Badge tone="gold" size="sm">
        <Gavel className="size-3" /> operator
      </Badge>
    );
  }
  return (
    <Badge tone="muted" size="sm">
      <RefreshCw className="size-3" /> op syncing
    </Badge>
  );
}

function timeAgo(at: Date): string {
  const secs = Math.max(0, Math.round((Date.now() - at.getTime()) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function StatusBadge({ status }: { status: string }) {
  const tone: BadgeProps["tone"] =
    status === "approved"
      ? "success"
      : status === "pending"
        ? "warning"
        : status === "revoked"
          ? "danger"
          : "muted";
  return <Badge tone={tone}>{status}</Badge>;
}

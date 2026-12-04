import { desc } from "drizzle-orm";
import { ShieldX, Ticket } from "lucide-react";

import { inviteLinks } from "@beacon/shared/db";
import { db } from "@/db/client";
import { revokeInvite } from "@/lib/actions/invites";
import { inviteStatus } from "@/lib/invite-policy";
import { PageHeader } from "@/components/app-chrome";
import { Badge, type BadgeProps } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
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
import { InviteCreateForm } from "./invite-create-form";
import { InviteCodeButton } from "./invite-code-button";

export default async function InvitesPage() {
  const rows = db
    .select()
    .from(inviteLinks)
    .orderBy(desc(inviteLinks.createdAt))
    .limit(100)
    .all();

  // Server-rendered wall-clock status for invite expiry.
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Ticket className="size-3.5" /> Admin
          </>
        }
        title="Invites"
        description="Create short invite codes and manage their lifecycle. No email: every invite is a code you can read aloud or type across devices."
      />

      <InviteCreateForm />

      {rows.length === 0 ? (
        <EmptyState
          icon={<Ticket />}
          title="No invites yet"
          description="Create an invite code above to let someone join the server."
        />
      ) : (
        <TableScroll>
          <Table className="min-w-[60rem]">
            <THead>
              <TR>
                <TH>Label</TH>
                <TH>Code</TH>
                <TH>Status</TH>
                <TH>Uses</TH>
                <TH>Approval</TH>
                <TH>Created</TH>
                <TH>Expires</TH>
                <TH className="text-right">Actions</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => {
                const status = inviteStatus(r, new Date(now));
                return (
                  <TR key={r.id}>
                    <TD>
                      <span className="font-medium text-text-secondary">
                        {r.label ?? (
                          <span className="text-text-faint italic">
                            untitled
                          </span>
                        )}
                      </span>
                    </TD>
                    <TD>
                      {status === "active" ? (
                        <InviteCodeButton inviteId={r.id} />
                      ) : (
                        <span className="text-text-faint">—</span>
                      )}
                    </TD>
                    <TD>
                      <InviteStatus status={status} />
                    </TD>
                    <TD className="font-mono text-xs">
                      {r.useCount}/{r.maxUses}
                    </TD>
                    <TD className="text-xs uppercase tracking-wider text-text-muted">
                      {r.approvalMode.replace("_", " ")}
                    </TD>
                    <TD className="font-mono text-2xs text-text-faint">
                      {r.createdAt.toISOString().slice(0, 16).replace("T", " ")}
                    </TD>
                    <TD className="font-mono text-2xs text-text-faint">
                      {r.expiresAt
                        ? r.expiresAt.toISOString().slice(0, 16).replace("T", " ")
                        : "never"}
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end gap-2">
                        {status !== "revoked" && status !== "used" ? (
                          <form action={revokeInvite}>
                            <input type="hidden" name="id" value={r.id} />
                            <Button type="submit" variant="destructive" size="sm">
                              <ShieldX />
                              Revoke
                            </Button>
                          </form>
                        ) : null}
                      </div>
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

function InviteStatus({ status }: { status: string }) {
  const tone: BadgeProps["tone"] =
    status === "active"
      ? "success"
      : status === "used"
        ? "muted"
        : status === "revoked"
          ? "danger"
          : "warning";
  return <Badge tone={tone}>{status}</Badge>;
}

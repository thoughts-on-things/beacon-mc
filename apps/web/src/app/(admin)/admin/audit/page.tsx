import Link from "next/link";
import { desc, eq, sql, and, like } from "drizzle-orm";
import { ArrowLeft, ArrowRight, Filter, ScrollText, Search } from "lucide-react";

import { apiTokens, auditLog, user } from "@beacon/shared/db";
import { db } from "@/db/client";
import { PageHeader } from "@/components/app-chrome";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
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
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";

const PAGE_SIZE = 50;

export default async function AuditPage(props: {
  searchParams: Promise<{ verb?: string; status?: string; page?: string }>;
}) {
  const sp = await props.searchParams;
  const verbFilter = sp.verb?.trim() ?? "";
  const statusFilter = sp.status?.trim() ?? "";
  const page = Math.max(1, Number(sp.page ?? "1"));
  const offset = (page - 1) * PAGE_SIZE;

  const conditions = [];
  if (verbFilter) conditions.push(like(auditLog.verb, `%${verbFilter}%`));
  if (statusFilter === "ok" || statusFilter === "error") {
    conditions.push(eq(auditLog.resultStatus, statusFilter));
  }
  const whereClause = conditions.length ? and(...conditions) : undefined;

  const rows = db
    .select({
      id: auditLog.id,
      ts: auditLog.ts,
      verb: auditLog.verb,
      resultStatus: auditLog.resultStatus,
      resultSummary: auditLog.resultSummary,
      argsJson: auditLog.argsJson,
      requestId: auditLog.requestId,
      channel: auditLog.channel,
      tokenLabel: apiTokens.label,
      tokenId: auditLog.apiTokenId,
      actorName: user.name,
    })
    .from(auditLog)
    .leftJoin(user, eq(user.id, auditLog.actorUserId))
    .leftJoin(apiTokens, eq(apiTokens.id, auditLog.apiTokenId))
    .where(whereClause)
    .orderBy(desc(auditLog.ts))
    .limit(PAGE_SIZE)
    .offset(offset)
    .all();

  const totalRow = db
    .select({ count: sql<number>`COUNT(*)` })
    .from(auditLog)
    .where(whereClause)
    .all();
  const total = totalRow[0]?.count ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <ScrollText className="size-3.5" /> Admin
          </>
        }
        title="Audit log"
        description="Admin actions and privileged RPC operations with actor, verb, status, and summary."
      />

      <Card className="mb-4">
        <CardContent className="p-4">
          <form
            method="GET"
            className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_minmax(8rem,12rem)_auto] sm:items-end"
          >
            <Field
              label={
                <>
                  <Search className="size-3.5" /> Verb
                </>
              }
              htmlFor="verb"
            >
              <Input
                id="verb"
                name="verb"
                defaultValue={verbFilter}
                placeholder="allowlist"
              />
            </Field>
            <Field label="Status" htmlFor="status">
              <NativeSelect
                id="status"
                name="status"
                defaultValue={statusFilter}
              >
                <option value="">all</option>
                <option value="ok">ok</option>
                <option value="error">error</option>
              </NativeSelect>
            </Field>
            <Button type="submit" variant="secondary">
              <Filter />
              Filter
            </Button>
          </form>
        </CardContent>
      </Card>

      <p className="mb-2 text-xs text-text-faint">
        {total} record{total === 1 ? "" : "s"} • page {page} of {lastPage}
      </p>

      {rows.length === 0 ? (
        <EmptyState
          icon={<ScrollText />}
          title="No audit events match"
          description="Try clearing your filters or come back later as activity accrues."
        />
      ) : (
        <TableScroll>
          <Table className="min-w-[52rem]">
            <THead>
              <TR>
                <TH>Time (UTC)</TH>
                <TH>Actor</TH>
                <TH>Verb</TH>
                <TH>Status</TH>
                <TH>Summary</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD className="whitespace-nowrap font-mono text-2xs text-text-faint">
                    {r.ts.toISOString().slice(0, 19).replace("T", " ")}
                  </TD>
                  <TD>
                    {r.actorName ?? <span className="text-text-faint">—</span>}
                    {r.channel === "config" ? (
                      <span className="block text-2xs text-text-faint">
                        via beacon.yaml
                        {r.tokenId ? ` · token ${r.tokenLabel ?? "(revoked)"}` : ""}
                      </span>
                    ) : null}
                  </TD>
                  <TD className="font-mono text-xs text-text-secondary">
                    {r.verb}
                  </TD>
                  <TD>
                    <Badge tone={r.resultStatus === "ok" ? "success" : "danger"}>
                      {r.resultStatus}
                    </Badge>
                  </TD>
                  <TD className="max-w-md truncate text-xs text-text-muted">
                    {r.resultSummary ?? r.argsJson ?? ""}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      )}

      <Pagination
        page={page}
        lastPage={lastPage}
        verb={verbFilter}
        status={statusFilter}
      />
    </section>
  );
}

function Pagination({
  page,
  lastPage,
  verb,
  status,
}: {
  page: number;
  lastPage: number;
  verb: string;
  status: string;
}) {
  if (lastPage <= 1) return null;
  const params = new URLSearchParams();
  if (verb) params.set("verb", verb);
  if (status) params.set("status", status);
  const qs = (n: number) => {
    const p = new URLSearchParams(params);
    if (n > 1) p.set("page", String(n));
    const s = p.toString();
    return s ? `?${s}` : "";
  };
  return (
    <nav className="mt-6 flex items-center justify-between">
      {page > 1 ? (
        <Button asChild variant="ghost" size="sm">
          <Link href={`/admin/audit${qs(page - 1)}`}>
            <ArrowLeft />
            Newer
          </Link>
        </Button>
      ) : (
        <span />
      )}
      {page < lastPage ? (
        <Button asChild variant="ghost" size="sm">
          <Link href={`/admin/audit${qs(page + 1)}`}>
            Older
            <ArrowRight />
          </Link>
        </Button>
      ) : (
        <span />
      )}
    </nav>
  );
}

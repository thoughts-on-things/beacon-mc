import { FileCode2, KeyRound, Lock, TerminalSquare } from "lucide-react";

import { getConfigManaged } from "@beacon/shared/config-managed-service";
import { PageHeader } from "@/components/app-chrome";
import { db } from "@/db/client";
import { listApiTokens, MAX_API_TOKENS } from "@/lib/api-token";
import { publicAppUrl } from "@/lib/atlas-auth";
import { requireAdmin } from "@/lib/auth-guards";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CopyButton,
  Mono,
} from "@thoughts-on-things/beacon-ui";
import { ApiTokens, ReleaseManagedButton } from "./config-as-code-client";

export const dynamic = "force-dynamic";

const SECTION_LABEL: Record<string, string> = {
  loadouts: "Loadouts, mods and server settings",
  backups: "Backup schedule, announcements and contents",
  map: "Map settings",
  chat: "Chat announcer",
};

export default async function ConfigAsCodePage() {
  await requireAdmin();
  const managed = getConfigManaged(db);
  const tokens = listApiTokens();
  const url = safeAppUrl();
  const quickstart = [
    `export BEACON_URL=${url ?? "https://your-beacon.example"}`,
    "export BEACON_API_TOKEN=bcn_…",
    "beacon config export   # writes beacon.yaml",
    "beacon config plan",
    "beacon config apply",
  ].join("\n");

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <FileCode2 className="size-3.5" /> Admin
          </>
        }
        title="Config as code"
        description="Keep this beacon's settings in a beacon.yaml file, review changes in pull requests, and apply them from CI."
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Lock className="size-4 text-text-faint" aria-hidden /> Managed sections
            </CardTitle>
            <CardDescription>
              Sections listed under <Mono>manage</Mono> in beacon.yaml are read-only
              here, so the file stays the source of truth.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {managed.sections.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing is managed by a file. Every setting is edited in the dashboard.
              </p>
            ) : (
              <>
                <ul className="flex flex-wrap gap-2">
                  {managed.sections.map((s) => (
                    <li key={s}>
                      <Badge tone="primary">{SECTION_LABEL[s] ?? s}</Badge>
                    </li>
                  ))}
                </ul>
                {managed.source ? (
                  <p className="text-sm break-all text-muted-foreground">
                    Source: <span className="text-foreground">{managed.source}</span>
                  </p>
                ) : null}
                <ReleaseManagedButton />
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-text-faint" aria-hidden /> API tokens
            </CardTitle>
            <CardDescription>
              A token acts as the admin who created it, for `beacon config` and other
              automation. Every change it makes is in the audit log under that admin.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ApiTokens
              tokens={tokens.map((t) => ({
                id: t.id,
                label: t.label,
                scope: t.scope,
                ownerName: t.ownerName,
                createdAt: t.createdAt.getTime(),
                lastUsedAt: t.lastUsedAt?.getTime() ?? null,
                expiresAt: t.expiresAt?.getTime() ?? null,
              }))}
              atCap={tokens.length >= MAX_API_TOKENS}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <TerminalSquare className="size-4 text-text-faint" aria-hidden /> Get started
            </CardTitle>
            <CardDescription>
              Export what this beacon runs today, commit it, and apply changes from
              then on. The full guide is at beacon-mc.io/docs/manage/config-as-code.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-start gap-2">
              <pre className="min-w-0 flex-1 overflow-x-auto rounded-block border border-border-strong bg-muted px-3 py-2 font-mono text-xs text-foreground shadow-(--shadow-field)">
                {quickstart}
              </pre>
              <CopyButton value={quickstart} iconOnly />
            </div>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}

function safeAppUrl(): string | null {
  try {
    return publicAppUrl();
  } catch {
    return null;
  }
}

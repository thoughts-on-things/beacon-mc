import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, FileCode2, LockKeyhole } from "lucide-react";

import { Badge, Button, Card, cn } from "@thoughts-on-things/beacon-ui";
import type { ConfigManaged } from "@beacon/shared/config-managed-service";

export const managedPanelStyle = "border-info/50 bg-info/5";

function ReadOnlyBadge() {
  return (
    <Badge tone="diamond" size="sm" className="gap-1">
      <LockKeyhole className="size-3" aria-hidden /> Read-only
    </Badge>
  );
}

// Compact counterpart for one setting inside a dashboard or checklist.
export function ManagedSettingLink() {
  return (
    <Link
      href="/admin/config"
      className="inline-flex flex-wrap items-center gap-2 text-sm text-info underline-offset-4 hover:underline"
    >
      <ReadOnlyBadge /> Managed in beacon.yaml
    </Link>
  );
}

// A card takes CardHeader and CardContent directly. A group can contain
// multiple panels, tabs and navigation. The boundary disappears in edit mode.
export function ManagedSettings({
  managed,
  subject,
  layout = "group",
  children,
}: {
  managed: Pick<ConfigManaged, "source"> | null;
  subject: string;
  layout?: "group" | "card";
  children: React.ReactNode;
}) {
  if (!managed) return layout === "card" ? <Card>{children}</Card> : children;
  const source = managed.source;
  const sourceUrl = source && /^https:\/\//.test(source) ? source : null;

  return (
    <section
      aria-label={`Read-only settings for ${subject}`}
      className={cn("min-w-0 rounded-lg border shadow-(--shadow-block-sm)", managedPanelStyle)}
    >
      <header className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-t-lg border-b border-info/30 bg-info/10 px-3.5 py-3 sm:px-5 sm:py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <h2 className="flex flex-wrap items-center gap-x-1.5 font-display text-base font-semibold text-foreground sm:text-lg">
              <FileCode2 className="mr-0.5 hidden size-5 text-info sm:block" aria-hidden />
              Managed in <code className="font-mono text-sm text-info sm:text-base">beacon.yaml</code>
            </h2>
            <ReadOnlyBadge />
          </div>
          <p className="mt-1 text-sm text-text-secondary sm:pl-7">
            To change {subject}, edit the file
            {source && !sourceUrl ? (
              <> in <span className="wrap-anywhere text-foreground">{source}</span></>
            ) : null}{" "}
            and apply it.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {sourceUrl ? (
            <Button asChild variant="outline" size="sm" className="border-info/40 bg-info/5 text-info hover:bg-info/15">
              <a href={sourceUrl} target="_blank" rel="noreferrer" title={sourceUrl}>
                View source <ArrowUpRight className="size-4" aria-hidden />
              </a>
            </Button>
          ) : null}
          <Button asChild variant="ghost" size="sm">
            <Link href="/admin/config">Config as code</Link>
          </Button>
        </div>
      </header>
      {layout === "card" ? children : (
        <div className="min-w-0 p-3 sm:p-5">{children}</div>
      )}
    </section>
  );
}

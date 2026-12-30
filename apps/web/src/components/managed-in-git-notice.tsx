import "server-only";

import Link from "next/link";
import { ArrowUpRight, FileCode2, LockKeyhole } from "lucide-react";

import {
  getConfigManaged,
  type ConfigManagedSection,
} from "@beacon/shared/config-managed-service";
import { Badge, Button } from "@thoughts-on-things/beacon-ui";
import { db } from "@/db/client";

// Read once per page so the notice and the choice of editor vs summary
// always reflect the same ownership, including when no source was supplied.
export function managedSection(section: ConfigManagedSection) {
  const managed = getConfigManaged(db);
  return managed.sections.includes(section) ? managed : null;
}

export function ManagedInGitNotice({
  managed,
  subject,
}: {
  managed: ReturnType<typeof managedSection>;
  subject: string;
}) {
  if (!managed) return null;
  const source = managed.source;
  const sourceUrl = source && /^https:\/\//.test(source) ? source : null;

  return (
    <aside className="mb-4 flex flex-col gap-3 rounded-block border border-info/40 bg-info/8 p-4 shadow-(--shadow-block-sm) lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span
          className="grid size-9 shrink-0 place-items-center rounded-block border border-info/40 bg-info/15 text-info"
          aria-hidden
        >
          <LockKeyhole className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-lg text-foreground">Managed in beacon.yaml</h2>
            <Badge tone="diamond" size="sm">Read-only</Badge>
          </div>
          <p className="mt-1 text-sm text-text-secondary">
            To change {subject}, edit the file
            {source && !sourceUrl ? (
              <> in <span className="break-all text-foreground">{source}</span></>
            ) : null}{" "}
            and apply it.
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {sourceUrl ? (
          <Button asChild variant="outline" size="sm">
            <a href={sourceUrl} target="_blank" rel="noreferrer" title={sourceUrl}>
              View source <ArrowUpRight className="size-4" aria-hidden />
            </a>
          </Button>
        ) : null}
        <Button asChild variant="ghost" size="sm">
          <Link href="/admin/config">
            <FileCode2 className="size-4" aria-hidden />
            Config as code
          </Link>
        </Button>
      </div>
    </aside>
  );
}

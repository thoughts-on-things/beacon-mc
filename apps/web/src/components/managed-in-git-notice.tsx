import "server-only";

import Link from "next/link";
import { FileCode2 } from "lucide-react";

import {
  getConfigManaged,
  type ConfigManagedSection,
} from "@beacon/shared/config-managed-service";
import { Button } from "@thoughts-on-things/beacon-ui";
import { db } from "@/db/client";

// Shown at the top of a page whose settings a beacon.yaml manages. admin-rpc
// refuses edits to a managed section, so this says why up front instead of
// letting a Save fail. Renders nothing when no listed section is managed.

const SECTION_LABEL: Record<ConfigManagedSection, string> = {
  loadouts: "Loadouts, mods and server settings",
  backups: "Backup schedule and announcements",
  map: "Map settings",
  chat: "Chat announcer settings",
};

export function ManagedInGitNotice({ sections }: { sections: ConfigManagedSection[] }) {
  const managed = getConfigManaged(db);
  const hits = sections.filter((s) => managed.sections.includes(s));
  if (hits.length === 0) return null;
  const source = managed.source;
  const sourceIsUrl = source ? /^https:\/\//.test(source) : false;

  return (
    <div className="mb-4 flex flex-col gap-3 rounded-block border border-info/40 bg-info/8 p-3 shadow-(--shadow-block-sm) sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span
          className="grid size-8 shrink-0 place-items-center rounded-block border border-info/40 bg-info/15 text-info"
          aria-hidden
        >
          <FileCode2 className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="font-pixel text-sm uppercase tracking-[0.16em] text-info">
            Managed in beacon.yaml
          </div>
          <p className="mt-0.5 text-sm text-text-secondary">
            {hits.map((s) => SECTION_LABEL[s]).join(" · ")} come from this
            beacon&apos;s config file, so changes here are refused. Edit the
            file
            {source ? (
              <>
                {" "}
                in{" "}
                {sourceIsUrl ? (
                  <a className="break-all text-foreground underline" href={source} rel="noreferrer">
                    {source}
                  </a>
                ) : (
                  <span className="break-all text-foreground">{source}</span>
                )}
              </>
            ) : null}{" "}
            and apply it instead.
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href="/admin/config">
            <FileCode2 className="size-4" />
            Config as code
          </Link>
        </Button>
      </div>
    </div>
  );
}

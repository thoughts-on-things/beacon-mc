import type { ReactNode } from "react";
import { Archive } from "lucide-react";

import { requireAdmin } from "@/lib/auth-guards";
import { readRunningOperation } from "@/lib/operations";
import { PageHeader } from "@/components/app-chrome";
import { ManagedInGitNotice } from "@/components/managed-in-git-notice";
import { SnapshotsSubNav } from "./snapshots-subnav";
import { SnapshotNowButton } from "./snapshot-now-button";

export const dynamic = "force-dynamic";

// The (admin) layout already wraps everything in AppChrome. This nested layout
// gives the Snapshots section a shared header + the primary "take a snapshot"
// actions (handy from any tab) and the section tab strip.
export default async function SnapshotsLayout({
  children,
}: {
  children: ReactNode;
}) {
  await requireAdmin();
  const running = readRunningOperation();
  const operationDisabledReason = running
    ? `An operation is already running (${running.kind})`
    : null;

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Archive className="size-3.5" /> Admin
          </>
        }
        title="Snapshots"
        description="Restore points for your world and server config — on demand or scheduled, deduplicated, and copied offsite."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* Config-only snapshot: instant, zero downtime */}
            <SnapshotNowButton
              kind="config"
              label="Save config"
              disabledReason={operationDisabledReason}
            />
            {/* Full snapshot: world + config */}
            <SnapshotNowButton
              kind="full"
              label="Snapshot now"
              disabledReason={operationDisabledReason}
            />
          </div>
        }
      />
      <ManagedInGitNotice sections={["backups"]} />
      <SnapshotsSubNav />
      {children}
    </section>
  );
}

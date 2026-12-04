import { Flag } from "lucide-react";

import { Badge } from "@thoughts-on-things/beacon-ui";
import type { ManagementReport } from "@thoughts-on-things/beacon-protocol/management";

const REPORT_TONE = {
  open: "warning",
  reviewed: "muted",
  dismissed: "muted",
} as const;

/**
 * Read-only inbox of public reports filed against this beacon. The operator
 * sees what was flagged; acting on a report is an Atlas moderation task, so
 * there are no controls here.
 */
export function ReportsInbox({ reports }: { reports: ManagementReport[] }) {
  if (reports.length === 0) {
    return (
      <div className="flex items-center gap-3 rounded-block border border-border bg-muted/40 px-4 py-3.5">
        <Flag className="size-5 shrink-0 text-text-faint" aria-hidden />
        <p className="text-sm text-text-secondary">
          No reports have been filed against this listing.
        </p>
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-2">
      {reports.map((report) => (
        <li
          key={report.id}
          className="rounded-block border border-border bg-muted/40 p-3.5"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="font-display text-sm text-foreground">
              {report.reason}
            </span>
            <Badge tone={REPORT_TONE[report.status]}>{report.status}</Badge>
          </div>
          {report.detail ? (
            <p className="mt-1.5 text-xs leading-relaxed text-text-secondary">
              {report.detail}
            </p>
          ) : null}
          <p className="mt-1.5 text-2xs text-text-faint">
            {new Date(report.createdAt).toLocaleString()}
          </p>
        </li>
      ))}
    </ul>
  );
}

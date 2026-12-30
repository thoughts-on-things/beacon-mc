import * as React from "react";
import Link from "next/link";
import { LockKeyhole } from "lucide-react";

import { Badge } from "@thoughts-on-things/beacon-ui";

// For a single managed setting on a page that otherwise stays editable.
export function ManagedSettingLink() {
  return (
    <Link
      href="/admin/config"
      className="inline-flex items-center gap-1.5 text-sm text-info underline-offset-4 hover:underline"
    >
      <LockKeyhole className="size-3.5" aria-hidden /> Managed in beacon.yaml
    </Link>
  );
}

// Saved values stay selectable and readable without mounting the form or
// starting any of its autosave effects.
export function SettingsSummary({ values }: { values: Record<string, React.ReactNode> }) {
  return (
    <dl className="divide-y divide-border/60 text-sm">
      {Object.entries(values).map(([label, value]) => (
        <div
          key={label}
          className="grid gap-1 py-2.5 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:items-baseline sm:gap-4"
        >
          <dt className="wrap-anywhere text-text-muted">{label}</dt>
          <dd className="whitespace-pre-wrap wrap-anywhere text-foreground">
            {typeof value === "boolean" ? (
              <Badge tone={value ? "success" : "muted"} size="sm">
                {value ? "On" : "Off"}
              </Badge>
            ) : value === "" ? "Unset" : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

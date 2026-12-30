"use client";

import * as React from "react";
import {
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  ScrollText,
  Sparkles,
} from "lucide-react";

import {
  modProviderLabel,
  providerProjectVersionUrl,
} from "@beacon/shared/mod-provider";
import {
  parseServerModsSelection,
  serverModKey,
  serializeServerModsSelection,
} from "@beacon/shared/server-mods-service";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button, CopyButton } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import { formatRelativeTime } from "@/lib/activity-format";
import { Markdown } from "@/components/markdown";
import { ModIcon } from "./mod-icon";
import type { ModsUpdate } from "./types";

// The "Updates available" surface. Given the upgrades admin-rpc found for the
// running set (`updates`) and the workbench's current selection (`stagedEnv`),
// it shows each pinned mod's current → newest build, lets the operator peek the
// changelog, and stages an upgrade with one click. Staging is delegated to the
// workbench (`onUpdate` / `onUpdateAll`) so there's a single source of truth for
// the pending selection and the apply gate stays in one place.
export function ModUpdatesPanel({
  updates,
  stagedEnv,
  noun,
  onUpdate,
  onUpdateAll,
}: {
  updates: ModsUpdate[];
  stagedEnv: string;
  noun: { one: string; many: string };
  onUpdate?: (update: ModsUpdate) => void;
  onUpdateAll?: (updates: ModsUpdate[]) => void;
}) {
  // What version each (provider, slug) is staged at right now, so a row
  // flips to "Staged" the instant its upgrade lands in the selection.
  const stagedVersionByKey = React.useMemo(() => {
    const map = new Map<string, string | null>();
    for (const entry of parseServerModsSelection(stagedEnv).entries) {
      map.set(serverModKey(entry), entry.versionId);
    }
    return map;
  }, [stagedEnv]);

  // An upgrade is "pending" only while its mod is still staged at exactly the
  // build it was found behind. Once it's at the target it's applied; if the
  // operator removed it, or deliberately pinned some OTHER version, it drops
  // off this panel — we don't fight a manual choice or re-add a removed mod.
  const pending = updates.filter(
    (u) => stagedVersionByKey.get(serverModKey(u)) === u.fromVersionId,
  );
  const appliedCount = updates.filter(
    (u) => stagedVersionByKey.get(serverModKey(u)) === u.toVersionId,
  ).length;

  // Nothing newer anywhere: a calm, muted confirmation rather than a loud
  // primary callout pointing at an empty list.
  if (updates.length === 0) {
    return (
      <div className="flex animate-fade-in items-center gap-2.5 rounded-block border border-border-strong bg-card px-4 py-2.5 text-sm text-text-secondary shadow-(--shadow-block-sm)">
        <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
        Your {noun.many} are all on their newest compatible build.
      </div>
    );
  }

  if (!onUpdate) {
    if (pending.length === 0) return null;
    return (
      <section className="space-y-3 border-t border-info/25 pt-4">
        <div>
          <h3 className="flex items-center gap-2 font-display text-lg font-semibold">
            Updates available <Badge tone="diamond" size="sm">{pending.length}</Badge>
          </h3>
          <p className="mt-1 text-sm text-text-secondary">
            Copy a new pin into the loadout’s mods list in <code>beacon.yaml</code>.
          </p>
        </div>
        <ul className="space-y-2.5">
          {pending.map((update) => (
            <UpdateRow key={serverModKey(update)} update={update} />
          ))}
        </ul>
      </section>
    );
  }
  const allStaged = pending.length === 0;
  return (
    <section className="animate-fade-in rounded-block border border-primary/40 bg-primary/5 shadow-(--shadow-block-md)">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-primary/25 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span
            className={cn(
              "grid size-9 shrink-0 place-items-center rounded-block border shadow-(--shadow-block-sm)",
              allStaged
                ? "border-success/45 bg-success/15 text-success"
                : "border-primary/45 bg-primary/15 text-primary",
            )}
            aria-hidden
          >
            {allStaged ? (
              <CheckCircle2 className="size-5" />
            ) : (
              <ArrowUpCircle className="size-5" />
            )}
          </span>
          <div>
            <h3 className="inline-flex items-center gap-2 font-pixel text-sm uppercase tracking-[0.16em] text-foreground">
              {allStaged ? "Updates staged" : "Updates available"}
              {pending.length > 0 ? (
                <Badge tone="primary" size="sm" className="tabular-nums">
                  {pending.length}
                </Badge>
              ) : null}
            </h3>
            <p className="mt-0.5 text-xs text-text-secondary">
              {allStaged
                ? `All ${appliedCount} update${
                    appliedCount === 1 ? "" : "s"
                  } staged — review the diff above, then apply.`
                : `${pending.length} ${pending.length === 1 ? noun.one : noun.many} ${
                    pending.length === 1 ? "has" : "have"
                  } a newer build for this server.`}
            </p>
          </div>
        </div>
        {pending.length > 0 && onUpdateAll ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => onUpdateAll(pending)}
          >
            <Sparkles className="size-4" aria-hidden />
            Update all
          </Button>
        ) : null}
      </header>

      {pending.length > 0 ? (
        <ul className="space-y-2.5 p-3">
          {pending.map((u) => (
            <UpdateRow
              key={serverModKey(u)}
              update={u}
              onUpdate={() => onUpdate(u)}
            />
          ))}
          {appliedCount > 0 ? (
            <li className="px-1 pt-0.5 text-2xs text-text-faint">
              <CheckCircle2 className="mr-1 inline size-3 text-success" aria-hidden />
              {appliedCount} update{appliedCount === 1 ? "" : "s"} already staged
              below.
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}

function UpdateRow({
  update,
  onUpdate,
}: {
  update: ModsUpdate;
  onUpdate?: () => void;
}) {
  const [showChangelog, setShowChangelog] = React.useState(false);
  const hasChangelog = Boolean(update.changelog && update.changelog.trim());
  const published = update.toPublishedAt
    ? formatRelativeTime(update.toPublishedAt)
    : null;

  return (
    <li className="rounded-block border border-border-strong bg-card p-3 shadow-(--shadow-block-sm) transition-colors duration-(--duration-fast) hover:border-primary/45">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <ModIcon iconUrl={update.iconUrl} alt={update.title} size="sm" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 wrap-anywhere">
              <span className="font-display text-foreground">
                {update.title}
              </span>
              {update.title.toLowerCase() !== update.slug.toLowerCase() ? (
                <span className="font-mono text-2xs text-text-faint">{update.slug}</span>
              ) : null}
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <VersionChip
                label={update.fromVersionNumber ?? "current"}
                tone="from"
              />
              <ArrowRight className="size-3.5 shrink-0 text-primary" aria-hidden />
              <VersionChip label={update.toVersionNumber} tone="to" />
              <Badge
                tone={update.toVersionType === "release" ? "primary" : "muted"}
                size="sm"
              >
                {update.toVersionType}
              </Badge>
              {published ? (
                <span className="text-2xs text-text-faint">· {published}</span>
              ) : null}
            </div>
          </div>
        </div>

        {onUpdate ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            className="w-full shrink-0 sm:w-auto sm:self-start"
            onClick={onUpdate}
          >
            <ArrowUpCircle className="size-4" aria-hidden />
            Update
          </Button>
        ) : (
          <CopyButton
            label="Copy pin"
            value={serializeServerModsSelection({
              entries: [{
                provider: update.provider,
                slug: update.slug,
                versionId: update.toVersionId,
              }],
            })}
          />
        )}
      </div>

      {hasChangelog ? (
        <div className="mt-2.5">
          <button
            type="button"
            onClick={() => setShowChangelog((v) => !v)}
            aria-expanded={showChangelog}
            className="inline-flex items-center gap-1.5 text-2xs uppercase tracking-[0.16em] text-text-faint transition-colors duration-(--duration-fast) hover:text-text-secondary"
          >
            <ScrollText className="size-3.5" aria-hidden />
            What&apos;s new
            <ChevronDown
              className={cn(
                "size-3.5 transition-transform duration-(--duration-fast)",
                showChangelog && "rotate-180",
              )}
              aria-hidden
            />
          </button>
          {showChangelog ? (
            <div className="mt-2 max-h-72 animate-fade-in overflow-auto rounded-block border border-border bg-card/60 p-3">
              <Markdown>{update.changelog ?? ""}</Markdown>
              <a
                href={providerProjectVersionUrl(update.provider, {
                  slug: update.slug,
                  versionId: update.toVersionId,
                })}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex items-center gap-1 text-2xs text-text-muted underline-offset-2 hover:text-foreground hover:underline"
              >
                <ExternalLink className="size-3" aria-hidden /> Full release on{" "}
                {modProviderLabel(update.provider)}
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function VersionChip({
  label,
  tone,
}: {
  label: string;
  tone: "from" | "to";
}) {
  return (
    <span
      className={cn(
        "rounded-block border px-2 py-0.5 font-display text-2xs",
        tone === "from"
          ? "border-border bg-muted/40 text-text-faint"
          : "border-primary/50 bg-primary/15 text-accent-foreground",
      )}
    >
      {label}
    </span>
  );
}

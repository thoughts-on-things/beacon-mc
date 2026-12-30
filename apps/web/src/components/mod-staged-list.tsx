"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Settings2, Trash2 } from "lucide-react";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import { ModIcon } from "@/app/(admin)/admin/server/mods/mod-icon";

// One staged mod, normalized across the three pickers (live server mods,
// loadout server mods, loadout client pack). Callers map their own state
// shape into this so the row chrome lives in exactly one place.
export type StagedModListItem = {
  slug: string;
  // The mod provider this row came from. `providerId` disambiguates rows
  // whose slugs collide across sources (and joins the row key);
  // `providerLabel` renders as a quiet source badge when set — pickers
  // show it so a mixed selection reads at a glance.
  providerId?: string;
  providerLabel?: string | null;
  title: string;
  iconUrl: string | null;
  // Pre-resolved version label, e.g. `versionNumber ?? versionId ??
  // "Unpinned"`. Pass null to render no version badge (the client pack
  // shows a "Needs a version" badge via `badges` instead).
  versionLabel: string | null;
  // Drives the version badge tone: a pinned version is primary, an
  // unpinned/placeholder label is a warning.
  pinned: boolean;
  // Optional one-liner under the title (server pickers show the Modrinth
  // description; the client pack omits it in favour of a reason field).
  description?: string | null;
  // Extra status badges rendered inline after the version badge.
  badges?: React.ReactNode;
  // Quiet, accented treatment for an auto-added dependency row so it reads
  // as subordinate to the mod that pulled it in.
  tone?: "default" | "dependency";
  // Block removal outright (e.g. a feature-managed mod). The reason becomes the
  // button's tooltip so the operator knows what to do. Prefer `confirmRemove`
  // for "we think you shouldn't" cases — Beacon's determination is a guide, not
  // a gate, so a dependency is removable after a confirm rather than locked.
  removeDisabled?: boolean;
  removeReason?: string;
  // When set, removing prompts with this message first. Lets a dependency stay
  // removable (operator override) while still warning what depends on it.
  confirmRemove?: string;
  // A dedicated feature owns this mod (spark, voice): removal is blocked here
  // and a link points to where it's actually configured. Implies
  // `removeDisabled`.
  manage?: { href: string; label: string };
};

// Shared staged-mod list. The identity area (icon + title + version) is a
// button that re-opens the project sheet to change the version when
// `onOpen` is provided; `renderControls` injects per-surface extras
// (e.g. the client pack's Required/Recommended toggle + reason textarea)
// beneath the row.
export function StagedModList({
  items,
  onOpen,
  onRemove,
  changeLabel = "Change version",
  renderControls,
  className,
}: {
  items: StagedModListItem[];
  // Callbacks receive the full item too, so a multi-provider caller can
  // act on the exact row instead of just the (possibly ambiguous) slug.
  onOpen?: (slug: string, item: StagedModListItem) => void;
  onRemove?: (slug: string, item: StagedModListItem) => void;
  changeLabel?: string;
  renderControls?: (item: StagedModListItem) => React.ReactNode;
  className?: string;
}) {
  return (
    <ul className={cn("divide-y divide-border/60", className)}>
      {items.map((item) => (
        <li
          key={item.providerId ? `${item.providerId}:${item.slug}` : item.slug}
          className={cn(
            "py-3 first:pt-0 last:pb-0",
            item.tone === "dependency" &&
              "rounded-block border-l-2 border-l-primary/40 bg-muted/15 pl-2",
          )}
        >
          <div className="flex items-start justify-between gap-2">
            <Identity item={item} changeLabel={changeLabel} onOpen={onOpen} />
            {onRemove ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${item.title}`}
                disabled={item.removeDisabled || Boolean(item.manage)}
                title={
                  item.removeDisabled || item.manage ? item.removeReason : undefined
                }
                onClick={() => {
                  if (
                    item.confirmRemove &&
                    !window.confirm(item.confirmRemove)
                  ) {
                    return;
                  }
                  onRemove(item.slug, item);
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            ) : null}
          </div>
          {item.manage ? (
            <div className="mt-1.5 pl-1.5">
              <Link
                href={item.manage.href}
                className="inline-flex items-center gap-1 text-2xs text-text-muted underline-offset-2 hover:text-foreground hover:underline"
              >
                {item.manage.label}
                <ArrowUpRight className="size-3" aria-hidden />
              </Link>
            </div>
          ) : null}
          {renderControls ? (
            <div className="mt-2 pl-1.5">{renderControls(item)}</div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Identity({
  item,
  changeLabel,
  onOpen,
}: {
  item: StagedModListItem;
  changeLabel: string;
  onOpen?: (slug: string, item: StagedModListItem) => void;
}) {
  const body = (
    <>
      <ModIcon iconUrl={item.iconUrl} alt={item.title} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-display text-foreground">
            {item.title}
          </span>
          {item.title.toLowerCase() !== item.slug.toLowerCase() ? (
            <span className="font-mono text-2xs text-text-faint">{item.slug}</span>
          ) : null}
          {item.providerLabel ? (
            <Badge tone="outline" size="sm">
              {item.providerLabel}
            </Badge>
          ) : null}
          {item.versionLabel ? (
            <Badge tone={item.pinned ? "primary" : "warning"} size="sm">
              {item.versionLabel}
            </Badge>
          ) : null}
          {item.badges}
          {onOpen ? (
            <span className="inline-flex items-center gap-1 text-2xs text-text-faint opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100">
              <Settings2 className="size-3" />
              {changeLabel}
            </span>
          ) : null}
        </div>
        {item.description ? (
          <p className="mt-0.5 line-clamp-1 text-sm text-text-secondary">
            {item.description}
          </p>
        ) : null}
      </div>
    </>
  );

  if (!onOpen) {
    return <div className="flex min-w-0 flex-1 items-start gap-3 px-1.5 py-1">{body}</div>;
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(item.slug, item)}
      aria-label={`${changeLabel}: ${item.title}`}
      className={cn(
        "group flex min-w-0 flex-1 items-start gap-3 rounded-block px-1.5 py-1 text-left",
        "transition-colors duration-(--duration-fast) hover:bg-muted/40",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
      )}
    >
      {body}
    </button>
  );
}

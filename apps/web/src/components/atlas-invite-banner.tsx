"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Globe, X } from "lucide-react";

import { Button, cn } from "@thoughts-on-things/beacon-ui";

/** Cookie that suppresses the invite on the admin overview once dismissed. */
export const ATLAS_INVITE_COOKIE = "atlas_invite_dismissed";

interface AtlasInviteBannerProps {
  /**
   * When true, render a dismiss control. Dismissal is remembered in a cookie
   * so the invite stays gone on the admin overview: but the Atlas page
   * always renders it non-dismissible, so the offer is never truly lost.
   */
  dismissible?: boolean;
  /** Homepage uses the compact right-rail treatment; admin keeps the banner. */
  layout?: "banner" | "card";
}

/**
 * The invitation to put this server on the Beacon Atlas: shown until the
 * listing actually publishes. Links into the guided onboarding flow.
 */
export function AtlasInviteBanner({
  dismissible = false,
  layout = "banner",
}: AtlasInviteBannerProps) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const isCard = layout === "card";

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-block border border-primary/35 bg-primary/[0.06] p-4 shadow-(--shadow-block-sm)",
        isCard
          ? "flex aspect-square flex-col justify-between gap-4"
          : "mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4",
      )}
    >
      <div
        className={cn(
          "relative flex min-w-0 gap-3",
          isCard ? "flex-col" : "flex-1 items-start",
        )}
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-block border border-primary/40 bg-primary/10 text-primary">
          <Globe className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="font-display text-sm font-semibold text-foreground">
            Put this server on the map
          </p>
          <p className="mt-0.5 text-sm leading-relaxed text-text-secondary">
            List your server on the public Beacon Atlas so players can discover
            it. A guided flow lights your beacon in a couple of minutes.
          </p>
        </div>
      </div>
      <Button
        asChild
        size="sm"
        className={cn("relative", isCard ? "w-full" : "shrink-0")}
      >
        <Link href="/admin/atlas">
          Light a beacon
          <ArrowRight className="size-4" aria-hidden />
        </Link>
      </Button>
      {dismissible ? (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => {
            document.cookie = `${ATLAS_INVITE_COOKIE}=1; path=/; max-age=${60 * 60 * 24 * 180}`;
            setHidden(true);
          }}
          className={cn(
            "grid place-items-center rounded-block text-text-faint transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isCard
              ? "absolute right-2 top-2 size-7"
              : "absolute right-2 top-2 size-6 sm:static sm:size-7",
          )}
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

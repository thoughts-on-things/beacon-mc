"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Package, X } from "lucide-react";

import { Button } from "@thoughts-on-things/beacon-ui";
import type { ClientPackSummary } from "@/lib/client-pack";

// Cookie that suppresses the home setup nudge once dismissed. Its value is
// the pack hash it was dismissed against, so a changed pack re-surfaces the
// card (the server compares the cookie to the live hash). Mirrors the
// AtlasInviteBanner dismissal convention.
export const CLIENT_SETUP_COOKIE = "client_setup_dismissed";

// A prominent "set up your client" nudge on the homepage: the install base's
// main path to the mod pack (the Connect overlay only auto-opens for brand-
// new users). Dismissal is per-pack via the cookie above.
export function ClientSetupCard({ pack }: { pack: ClientPackSummary }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  const detail =
    pack.requiredCount > 0
      ? `${pack.modCount} mod${pack.modCount === 1 ? "" : "s"} (${pack.requiredCount} required) for ${pack.loaderLabel} ${pack.mcVersion}.`
      : `${pack.modCount} recommended mod${pack.modCount === 1 ? "" : "s"} for ${pack.loaderLabel} ${pack.mcVersion}.`;

  return (
    <div className="relative mb-4 flex flex-col gap-3 overflow-hidden rounded-block border-2 border-primary/40 bg-primary/[0.06] p-4 shadow-(--shadow-block-sm) sm:flex-row sm:items-center sm:gap-4">
      <span
        aria-hidden
        className="pointer-events-none absolute -right-8 -top-10 size-32 rounded-full bg-primary/15 blur-2xl"
      />
      <span className="grid size-9 shrink-0 place-items-center rounded-block border border-primary/40 bg-primary/10 text-primary shadow-(--shadow-block-sm)">
        <Package className="size-4" aria-hidden />
      </span>
      <div className="relative flex-1">
        <p className="font-display text-sm font-semibold text-foreground">
          Set up your client to play
        </p>
        <p className="mt-0.5 text-sm leading-relaxed text-text-secondary">
          This server runs <span className="text-foreground">{pack.name}</span>:{" "}
          {detail} Grab the one-click pack before you hop on.
        </p>
      </div>
      <Button asChild size="sm" className="relative shrink-0">
        <Link href={pack.installHref}>
          Set up mods
          <ArrowRight className="size-4" aria-hidden />
        </Link>
      </Button>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => {
          document.cookie = `${CLIENT_SETUP_COOKIE}=${pack.hash}; path=/; max-age=${60 * 60 * 24 * 180}`;
          setHidden(true);
        }}
        className="absolute right-2 top-2 grid size-6 place-items-center rounded-block text-text-faint transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:static sm:size-7"
      >
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}

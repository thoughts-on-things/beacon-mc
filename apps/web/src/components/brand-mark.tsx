import * as React from "react";
import Link from "next/link";

import { BeaconMark } from "@/components/beacon-mark";
import { cn } from "@thoughts-on-things/beacon-ui";

interface BrandMarkProps {
  badge?: string;
  href?: string;
  className?: string;
  /** Rendered width of the beacon glyph in px. Defaults to 28. */
  size?: number;
}

export function BrandMark({
  badge,
  href = "/",
  className,
  size = 28,
}: BrandMarkProps) {
  const inner = (
    <>
      <BeaconMark
        size={size}
        className={cn(
          "transition-[filter] duration-200",
          "group-hover:[filter:drop-shadow(0_0_6px_color-mix(in_oklab,var(--color-primary)_55%,transparent))]",
          "group-focus-visible:[filter:drop-shadow(0_0_6px_color-mix(in_oklab,var(--color-primary)_55%,transparent))]",
        )}
      />
      <span
        className={cn(
          "font-display text-base font-semibold leading-none",
          "text-foreground",
        )}
      >
        beacon
      </span>
      {badge ? (
        <span
          className={cn(
            "hidden font-pixel text-2xs uppercase leading-none tracking-[0.18em]",
            "text-text-faint lg:inline",
          )}
        >
          {badge}
        </span>
      ) : null}
    </>
  );

  return (
    <Link
      href={href}
      aria-label="Beacon home"
      className={cn(
        "group inline-flex shrink-0 items-center gap-2.5 rounded-block text-foreground",
        "transition-opacity hover:opacity-95",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
    >
      {inner}
    </Link>
  );
}

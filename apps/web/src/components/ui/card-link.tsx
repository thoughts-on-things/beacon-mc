import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";

// The standard card-corner action: a quiet pixel-caps link ("View all",
// "Manage", …) that pairs with `CardAction`. One component so every card
// corner reads identically.
export function CardLink({
  href,
  children,
  external = false,
  className,
  "aria-label": ariaLabel,
}: {
  href: string;
  children: ReactNode;
  external?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const linkClass = cn(
    "group/cardlink inline-flex items-center gap-1 rounded-block px-1 py-0.5",
    "font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-primary",
    "underline-offset-4 transition-colors hover:underline",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    className,
  );
  const arrow = (
    <ArrowUpRight
      aria-hidden
      className="size-3 transition-transform duration-(--duration-fast) group-hover/cardlink:-translate-y-px group-hover/cardlink:translate-x-px"
    />
  );
  if (external) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={linkClass}
        aria-label={ariaLabel}
      >
        {children}
        {arrow}
      </a>
    );
  }
  return (
    <Link href={href} className={linkClass} aria-label={ariaLabel}>
      {children}
      {arrow}
    </Link>
  );
}

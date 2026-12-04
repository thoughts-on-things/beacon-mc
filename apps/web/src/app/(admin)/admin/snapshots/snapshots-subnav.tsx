"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Archive, CalendarClock, HardDrive } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";

// Snapshots is a core feature with three distinct concerns, so it gets its own
// section tab strip rather than a single wall of cards: the library you restore
// from, when snapshots run, and where the bytes live.
const TABS = [
  { href: "/admin/snapshots", label: "Snapshots", icon: Archive },
  { href: "/admin/snapshots/schedule", label: "Schedule", icon: CalendarClock },
  { href: "/admin/snapshots/storage", label: "Storage", icon: HardDrive },
] as const;

export function SnapshotsSubNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Snapshot sections"
      className="mb-6 flex flex-wrap items-center gap-1 rounded-block border border-border bg-muted/30 p-1 shadow-sm"
    >
      {TABS.map(({ href, label, icon: Icon }) => {
        // The library tab owns the section root exactly; the others match their
        // own subtree so deep links stay highlighted.
        const isActive =
          href === "/admin/snapshots"
            ? pathname === "/admin/snapshots"
            : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "relative inline-flex items-center gap-1.5 rounded-[calc(var(--radius-block)-0.25rem)] px-3 py-1.5 font-display text-sm font-medium",
              "transition-colors duration-(--duration-fast)",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
              isActive
                ? "bg-background text-foreground shadow-sm ring-1 ring-inset ring-border-strong"
                : "text-text-muted hover:bg-background/60 hover:text-foreground",
            )}
          >
            <Icon
              className={cn(
                "size-4",
                isActive ? "text-primary" : "text-text-faint",
              )}
              aria-hidden
            />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

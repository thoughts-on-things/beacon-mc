"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, SquarePen } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";

const TABS = [
  { href: "/admin/atlas", label: "Overview", icon: LayoutDashboard },
  { href: "/admin/atlas/profile", label: "Profile", icon: SquarePen },
] as const;

/** Tab strip above every `/admin/atlas/*` page: mirrors the Server hub. */
export function AtlasSubNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Atlas sections"
      className="mb-6 flex flex-wrap gap-1 border-b border-border/60 pb-0"
    >
      {TABS.map(({ href, label, icon: Icon }) => {
        const isActive =
          href === "/admin/atlas"
            ? pathname === "/admin/atlas"
            : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "relative inline-flex items-center gap-1.5 px-3 py-2 font-display text-sm font-medium",
              "transition-colors duration-(--duration-fast)",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              isActive
                ? "text-accent-foreground"
                : "text-text-muted hover:text-foreground",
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
            {isActive ? (
              <span
                aria-hidden
                className="absolute inset-x-1 -bottom-px h-[2px] rounded-t-[1px] bg-primary shadow-[0_0_6px_color-mix(in_oklab,var(--color-primary)_60%,transparent)]"
              />
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}

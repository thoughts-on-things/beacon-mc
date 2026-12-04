"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Compass,
  BookOpenText,
  Download,
  House,
  MessageSquare,
  Menu,
  Package,
  Server,
  Trophy,
  Users,
} from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@thoughts-on-things/beacon-ui";
import { BeaconMark } from "@/components/beacon-mark";
import { UserMenu } from "@/components/user-menu";
import { WorkspaceSwitch } from "@/components/workspace-switch";

interface NavLeaf {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Active only on an exact pathname match (used for the Home root). */
  exact?: boolean;
  /** Additional routes that belong to this destination's information space. */
  aliases?: string[];
}

interface NavGroup {
  label?: string;
  items: NavLeaf[];
}

/**
 * The player Hub information architecture: a primary "explore" group plus a
 * lighter "get set up" group. Mirrors the operator console's grouped rail so
 * the two spaces feel like siblings, not strangers.
 */
function buildGroups(hasModProfile: boolean): NavGroup[] {
  const setup: NavLeaf[] = [
    { href: "/downloads", label: "Downloads", icon: Download },
  ];
  if (hasModProfile) {
    setup.push({ href: "/install-guide", label: "Mod setup", icon: Package });
  }
  return [
    {
      items: [
        { href: "/", label: "Home", icon: House, exact: true },
        {
          href: "/chronicle",
          label: "Chronicle",
          icon: BookOpenText,
          aliases: ["/today"],
        },
        { href: "/map", label: "Map", icon: Compass },
        { href: "/players", label: "Players", icon: Users },
        { href: "/leaderboards", label: "Leaderboards", icon: Trophy },
        { href: "/chat", label: "Chat", icon: MessageSquare },
      ],
    },
    { label: "Get set up", items: setup },
  ];
}

function matches(item: NavLeaf, pathname: string): boolean {
  if (item.exact) return pathname === item.href;
  return [item.href, ...(item.aliases ?? [])].some(
    (href) => pathname === href || pathname.startsWith(`${href}/`),
  );
}

/** The longest matching href wins, so /players/setup beats /. */
function useActiveHref(groups: NavGroup[]): string | undefined {
  const pathname = usePathname() ?? "";
  return groups
    .flatMap((g) => g.items)
    .filter((item) => matches(item, pathname))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
}

function SidebarNav({
  groups,
  activeHref,
  onNavigate,
}: {
  groups: NavGroup[];
  activeHref?: string;
  onNavigate?: () => void;
}) {
  return (
    <nav
      aria-label="Hub"
      className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-3"
    >
      {groups.map((group, gi) => (
        <div key={group.label ?? gi} className="flex flex-col gap-0.5">
          {group.label ? (
            <div className="px-2.5 pb-1 pt-3 font-pixel text-2xs uppercase tracking-[0.1em] text-text-fainter">
              {group.label}
            </div>
          ) : null}
          {group.items.map((item) => {
            const isActive = activeHref === item.href;
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "group flex items-center gap-2.5 rounded px-2.5 py-2 text-sm font-semibold",
                  "transition-colors duration-(--duration-fast)",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                  isActive
                    ? "bg-primary/12 text-accent-foreground"
                    : "text-text-muted hover:bg-surface hover:text-foreground",
                )}
              >
                <Icon
                  className={cn(
                    "size-4 shrink-0",
                    isActive ? "text-primary" : "text-text-faint",
                  )}
                />
                <span className="flex-1 truncate">{item.label}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function ServerCard({
  versionLabel,
  address,
}: {
  versionLabel: string;
  address: string | null;
}) {
  return (
    <div className="mx-3 mb-1 flex items-center gap-2.5 rounded-md border border-border bg-card px-3 py-2.5 shadow-(--shadow-bevel)">
      <span className="grid size-7 shrink-0 place-items-center rounded bg-primary/12">
        <Server className="size-3.5 text-primary" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate font-mono text-xs font-bold text-foreground">
          {versionLabel}
        </div>
        {address ? (
          <div className="truncate font-mono text-2xs text-text-faint">
            {address}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface HubSidebarData {
  isAdmin: boolean;
  versionLabel: string;
  beaconVersion: string;
  address: string | null;
  updateAvailable: boolean;
  hasModProfile: boolean;
  account: {
    name: string;
    mcUsername?: string | null;
    mcUuid?: string | null;
    role: string;
    hasModProfile?: boolean;
  };
  signOutAction: () => void | Promise<void>;
}

function Brand({ beaconVersion }: { beaconVersion: string }) {
  return (
    <Link
      href="/"
      aria-label="Beacon home"
      className="group flex items-center gap-2.5 px-4 pb-2 pt-4"
    >
      <BeaconMark size={22} />
      <span className="font-display text-lg font-extrabold leading-none text-foreground">
        beacon
      </span>
      <span className="font-mono text-2xs text-text-fainter">
        {beaconVersion}
      </span>
    </Link>
  );
}

/** The fixed desktop Hub rail (lg+). */
export function HubSidebar(data: HubSidebarData) {
  const groups = React.useMemo(
    () => buildGroups(data.hasModProfile),
    [data.hasModProfile],
  );
  const activeHref = useActiveHref(groups);
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-background lg:flex lg:sticky lg:top-0 lg:h-screen lg:self-start">
      <Brand beaconVersion={data.beaconVersion} />
      {data.isAdmin ? (
        <div className="px-3 pb-2.5">
          <WorkspaceSwitch block consoleAttention={data.updateAvailable} />
        </div>
      ) : null}
      <ServerCard versionLabel={data.versionLabel} address={data.address} />
      <SidebarNav groups={groups} activeHref={activeHref} />
      <div className="border-t border-border p-3">
        <UserMenu
          name={data.account.name}
          mcUsername={data.account.mcUsername}
          mcUuid={data.account.mcUuid}
          role={data.account.role}
          hasModProfile={data.account.hasModProfile}
          signOutAction={data.signOutAction}
          details
        />
      </div>
    </aside>
  );
}

/** The mobile menu button + slide-out rail (below lg). */
export function HubMobileNav(data: HubSidebarData) {
  const [open, setOpen] = React.useState(false);
  const groups = React.useMemo(
    () => buildGroups(data.hasModProfile),
    [data.hasModProfile],
  );
  const activeHref = useActiveHref(groups);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Open menu"
        onClick={() => setOpen(true)}
        className="lg:hidden"
      >
        <Menu />
      </Button>
      <SheetContent side="left" className="w-72 p-0" showCloseButton={false}>
        <SheetHeader className="sr-only">
          <SheetTitle>Hub navigation</SheetTitle>
        </SheetHeader>
        <div className="flex h-full flex-col">
          <Brand beaconVersion={data.beaconVersion} />
          {data.isAdmin ? (
            <div className="px-3 pb-2.5">
              <WorkspaceSwitch
                block
                consoleAttention={data.updateAvailable}
                onNavigate={() => setOpen(false)}
              />
            </div>
          ) : null}
          <ServerCard versionLabel={data.versionLabel} address={data.address} />
          <SidebarNav
            groups={groups}
            activeHref={activeHref}
            onNavigate={() => setOpen(false)}
          />
          <div className="border-t border-border p-3">
            <UserMenu
              name={data.account.name}
              mcUsername={data.account.mcUsername}
              mcUuid={data.account.mcUuid}
              role={data.account.role}
              hasModProfile={data.account.hasModProfile}
              signOutAction={data.signOutAction}
              className="w-full justify-start"
            />
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

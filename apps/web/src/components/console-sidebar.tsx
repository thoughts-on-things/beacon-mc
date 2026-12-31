"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Archive,
  Cpu,
  FileCode2,
  Gamepad2,
  Gavel,
  Globe,
  Globe2,
  Layers,
  LayoutDashboard,
  ListChecks,
  Map,
  Menu,
  Mic,
  Puzzle,
  Rocket,
  ScrollText,
  Server,
  ShieldCheck,
  Sliders,
  Terminal,
  Ticket,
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
  /** Active only on an exact pathname match (used for the /admin root). */
  exact?: boolean;
  /** Extra path prefixes that should also light this item. */
  also?: string[];
  /** Renders an attention dot when true. */
  badge?: boolean;
}

interface NavGroup {
  label: string;
  items: NavLeaf[];
}

/**
 * The operator console information architecture, grouped Manage / Moderate /
 * Server / Network. Every existing /admin destination has a home here — the
 * sidebar retires the old "Admin" dropdown and the per-section sub-navs.
 */
function buildGroups(updateAvailable: boolean): NavGroup[] {
  return [
    {
      label: "Manage",
      items: [
        { href: "/admin", label: "Dashboard", icon: LayoutDashboard, exact: true },
        { href: "/admin/console", label: "Console", icon: Terminal },
        { href: "/admin/people", label: "Players", icon: Users },
        { href: "/admin/server/worlds", label: "Worlds", icon: Globe2 },
        { href: "/admin/snapshots", label: "Snapshots", icon: Archive },
      ],
    },
    {
      label: "Moderate",
      items: [
        { href: "/admin/invites", label: "Invites", icon: Ticket },
        { href: "/admin/audit", label: "Audit log", icon: ScrollText },
      ],
    },
    {
      label: "Server",
      items: [
        {
          href: "/admin/server",
          label: "Status",
          icon: Server,
          also: ["/admin/server/activity"],
        },
        { href: "/admin/server/config", label: "Settings", icon: Sliders },
        { href: "/admin/server/game-rules", label: "Game rules", icon: Gavel },
        { href: "/admin/server/mods", label: "Mods", icon: Puzzle },
        { href: "/admin/server/loadouts", label: "Loadouts", icon: Layers },
        { href: "/admin/server/voice", label: "Voice", icon: Mic },
        { href: "/admin/server/bedrock", label: "Bedrock", icon: Gamepad2 },
        { href: "/admin/server/map", label: "Map", icon: Map },
        { href: "/admin/server/performance", label: "Performance", icon: Cpu },
        { href: "/admin/server/security", label: "Security", icon: ShieldCheck },
      ],
    },
    {
      label: "Network",
      items: [
        { href: "/admin/atlas", label: "Atlas", icon: Globe },
        { href: "/admin/settings", label: "Onboarding", icon: ListChecks },
        { href: "/admin/config", label: "Config as code", icon: FileCode2 },
        { href: "/admin/updates", label: "Updates", icon: Rocket, badge: updateAvailable },
      ],
    },
  ];
}

function matches(item: NavLeaf, pathname: string): boolean {
  if (item.exact) return pathname === item.href;
  const hit = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
  return hit(item.href) || (item.also?.some(hit) ?? false);
}

/** The longest matching href wins, so /admin/server/worlds beats /admin/server. */
function useActiveHref(groups: NavGroup[]): string | undefined {
  const pathname = usePathname() ?? "";
  const all = groups.flatMap((g) => g.items);
  return all
    .filter((item) => matches(item, pathname))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
}

function NavBadgeDot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 rounded-full bg-primary shadow-[0_0_6px_color-mix(in_oklab,var(--color-primary)_70%,transparent)]",
        className,
      )}
    />
  );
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
      aria-label="Operator"
      className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-3"
    >
      {groups.map((group) => (
        <div key={group.label} className="flex flex-col gap-0.5">
          <div className="px-2.5 pb-1 pt-3 font-pixel text-2xs uppercase tracking-[0.1em] text-text-fainter">
            {group.label}
          </div>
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
                {item.badge ? <NavBadgeDot /> : null}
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

export interface ConsoleSidebarData {
  versionLabel: string;
  beaconVersion: string;
  address: string | null;
  updateAvailable: boolean;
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
      href="/admin"
      aria-label="Beacon operator console"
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

/** The fixed desktop operator rail (lg+). */
export function ConsoleSidebar(data: ConsoleSidebarData) {
  const groups = React.useMemo(
    () => buildGroups(data.updateAvailable),
    [data.updateAvailable],
  );
  const activeHref = useActiveHref(groups);
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-background lg:flex lg:sticky lg:top-0 lg:h-screen lg:self-start">
      <Brand beaconVersion={data.beaconVersion} />
      <div className="px-3 pb-2.5">
        <WorkspaceSwitch block />
      </div>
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
export function ConsoleMobileNav(data: ConsoleSidebarData) {
  const [open, setOpen] = React.useState(false);
  const groups = React.useMemo(
    () => buildGroups(data.updateAvailable),
    [data.updateAvailable],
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
          <SheetTitle>Operator navigation</SheetTitle>
        </SheetHeader>
        <div className="flex h-full flex-col">
          <Brand beaconVersion={data.beaconVersion} />
          <div className="px-3 pb-2.5">
            <WorkspaceSwitch block onNavigate={() => setOpen(false)} />
          </div>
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

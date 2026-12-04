"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Gamepad2, Shield } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";

interface WorkspaceSwitchProps {
  /** Full-width 50/50 segments (sidebar / mobile sheet). Default: compact (header). */
  block?: boolean;
  /** Attention dot on the Console segment — e.g. an update is waiting. */
  consoleAttention?: boolean;
  /** Fired when a segment is tapped, so a mobile sheet can close itself. */
  onNavigate?: () => void;
  className?: string;
}

interface SegmentProps {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  block?: boolean;
  attention?: boolean;
  onNavigate?: () => void;
}

function Segment({
  href,
  label,
  icon: Icon,
  active,
  block,
  attention,
  onNavigate,
}: SegmentProps) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
      className={cn(
        "relative inline-flex items-center justify-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-semibold leading-none",
        "transition-[color,background-color] duration-(--duration-fast)",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
        block && "flex-1",
        active
          ? "bg-primary/15 text-accent-foreground shadow-(--shadow-bevel)"
          : "text-text-muted hover:bg-surface hover:text-foreground",
      )}
    >
      <Icon
        className={cn(
          "size-3.5 shrink-0",
          active ? "text-primary" : "text-text-faint",
        )}
      />
      <span>{label}</span>
      {attention ? (
        <span
          aria-hidden
          className="size-1.5 rounded-full bg-primary shadow-[0_0_6px_color-mix(in_oklab,var(--color-primary)_70%,transparent)]"
        />
      ) : null}
    </Link>
  );
}

/**
 * The Hub ↔ Console workspace switch. Beacon has two distinct spaces — the
 * player **Hub** (top-nav, everyone) and the operator **Console** (sidebar,
 * admins only). This two-segment control is the single deliberate door between
 * them, rendered in both shells so an admin always knows which space they're in
 * and crosses over on purpose. Players never see it (the caller gates on role).
 */
export function WorkspaceSwitch({
  block,
  consoleAttention,
  onNavigate,
  className,
}: WorkspaceSwitchProps) {
  const pathname = usePathname() ?? "";
  const inConsole = pathname === "/admin" || pathname.startsWith("/admin/");
  return (
    <div
      role="group"
      aria-label="Switch workspace"
      className={cn(
        "inline-flex items-center gap-0.5 rounded-md border border-border bg-card/60 p-0.5",
        block && "flex w-full",
        className,
      )}
    >
      <Segment
        href="/"
        label="Hub"
        icon={Gamepad2}
        active={!inConsole}
        block={block}
        onNavigate={onNavigate}
      />
      <Segment
        href="/admin"
        label="Console"
        icon={Shield}
        active={inConsole}
        block={block}
        attention={consoleAttention && !inConsole}
        onNavigate={onNavigate}
      />
    </div>
  );
}

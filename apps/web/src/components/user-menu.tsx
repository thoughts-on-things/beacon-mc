"use client";

import * as React from "react";
import {
  ChevronsUpDown,
  LogOut,
  Package,
  User as UserIcon,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";

import { cn } from "@thoughts-on-things/beacon-ui";
import { skinSrc } from "@/lib/avatar";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { PlayerFace } from "@thoughts-on-things/beacon-ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@thoughts-on-things/beacon-ui";

interface UserMenuProps {
  name: string;
  mcUsername?: string | null;
  mcUuid?: string | null;
  role: "admin" | "player" | string;
  /** Whether a client mod profile is published: gates the install guide link. */
  hasModProfile?: boolean;
  signOutAction: () => void | Promise<void>;
  className?: string;
  /**
   * When true, the trigger is a full-width account row (avatar + name + role +
   * chevron) instead of the bare avatar. Used in the console sidebar footer.
   */
  details?: boolean;
}

export function UserMenu({
  name,
  mcUsername,
  mcUuid,
  role,
  hasModProfile = false,
  signOutAction,
  className,
  details = false,
}: UserMenuProps) {
  const display = mcUsername ?? name;
  const initials = (mcUsername ?? name)
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 2)
    .toUpperCase() || "MC";
  const avatarSeed = mcUuid ?? mcUsername ?? null;
  // Match the recipe used by every other player head in the app: a PlayerFace
  // cropped from the first-party /api/skin texture, pixelated, ring-1.
  const headUrl = avatarSeed ? skinSrc(avatarSeed) : null;
  const profileHref = mcUsername
    ? `/players/${encodeURIComponent(mcUsername.toLowerCase())}`
    : null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Account menu"
        className={cn(
          "group rounded-block",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
          details
            ? "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface"
            : "inline-flex shrink-0 items-center transition-transform duration-(--duration-fast) hover:-translate-y-px",
          className,
        )}
      >
        {headUrl ? (
          <PlayerFace
            src={headUrl}
            size={32}
            className={cn(
              "pixelated size-8 rounded-block bg-secondary/60 ring-1 ring-border-strong shadow-(--shadow-block-sm)",
              "transition-[box-shadow,outline-color] duration-(--duration-fast)",
              "group-hover:ring-primary/55 group-hover:shadow-(--shadow-block-glow)",
              "group-data-[state=open]:ring-primary/55",
            )}
            alt=""
          />
        ) : (
          <span
            className={cn(
              "grid size-8 place-items-center rounded-block bg-secondary/60 ring-1 ring-border-strong shadow-(--shadow-block-sm)",
              "font-pixel text-2xs font-semibold uppercase tracking-wide text-text-secondary",
              "transition-[box-shadow] duration-(--duration-fast)",
              "group-hover:ring-primary/55 group-hover:shadow-(--shadow-block-glow)",
              "group-data-[state=open]:ring-primary/55",
            )}
          >
            {initials}
          </span>
        )}
        {details ? (
          <>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-xs font-semibold text-foreground">
                {display}
              </span>
              <span className="block truncate font-mono text-2xs text-text-faint">
                {role}
              </span>
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-text-faint" aria-hidden />
          </>
        ) : (
          <span className="sr-only">{display}</span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[14rem]">
        <DropdownMenuLabel className="flex flex-col gap-1 normal-case tracking-normal">
          <span className="font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-text-faint">
            Signed in
          </span>
          <span className="truncate font-display text-sm font-semibold text-foreground">
            {mcUsername ?? name}
          </span>
          {mcUsername && mcUsername !== name ? (
            <span className="truncate text-xs text-text-muted">@{name}</span>
          ) : null}
          <Badge tone={role === "admin" ? "primary" : "muted"} className="mt-1 self-start">
            {role === "admin" ? <ShieldCheck className="size-3" /> : <UserIcon className="size-3" />}
            {role}
          </Badge>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/">
            <UserIcon />
            Dashboard
          </Link>
        </DropdownMenuItem>
        {profileHref ? (
          <DropdownMenuItem asChild>
            <Link href={profileHref}>
              <ShieldCheck />
              My profile
            </Link>
          </DropdownMenuItem>
        ) : null}
        {hasModProfile ? (
          <DropdownMenuItem asChild>
            <Link href="/install-guide">
              <Package />
              Mod install guide
            </Link>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          tone="destructive"
          onSelect={(event) => {
            event.preventDefault();
            void signOutAction();
          }}
        >
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

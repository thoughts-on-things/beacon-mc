"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import {
  BookOpenText,
  ChevronDown,
  Download,
  FileDown,
  Rocket,
} from "lucide-react";

import { buildPlayUri } from "@thoughts-on-things/beacon-protocol/play";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  cn,
} from "@thoughts-on-things/beacon-ui";

/**
 * The canonical "Play" affordance: a split button. The main segment fires the
 * one-click `beacon://play/<id>` deep link into the Beacon Launcher; the
 * attached chevron opens every other way in — the `.mrpack` download, the
 * manual setup guide, and the launcher download — so the alternative paths are
 * one click away instead of buried on other pages.
 *
 * Member-only loadouts use a same-origin `/launcher/play/<id>` href instead of
 * a raw `beacon://` href. That route verifies the user's web session (sending a
 * non-approved visitor to pending/join), then redirects to the `beacon://play`
 * deep link. The launcher authorizes the manifest with its own Beacon session,
 * so the link carries no credential.
 *
 * The click also runs a best-effort "is a launcher installed?" check and
 * reveals a get-the-launcher hint when it looks like none is. There is NO web
 * API that reports whether a custom-scheme handler exists, so the check is a
 * heuristic: launching the app backgrounds this page. The fallback is
 * *non-destructive* (reveal a hint, never navigate away) precisely because the
 * heuristic is fuzzy — a stray hint shown to someone who already has the
 * launcher is harmless, whereas yanking an installed user to a download page
 * mid-launch would look broken.
 */

/**
 * Grace period for the OS to hand the deep link to the launcher before we
 * assume none is installed. The app foregrounding fires `visibilitychange`
 * (→ hidden) well inside this, which cancels the reveal; it can be generous
 * because being wrong only shows a harmless hint.
 */
const HANDOFF_GRACE_MS = 1500;

export function PlayCta({
  beaconOrigin,
  loadoutId,
  requiresHandoffToken = false,
  installsMods = false,
  packDownloadHref,
  installGuideHref,
  launcherDownloadHref,
  size = "md",
  menuAlign = "end",
  block = false,
  className,
}: {
  beaconOrigin: string;
  loadoutId: string;
  requiresHandoffToken?: boolean;
  /** Whether the launcher will install mods (drives the menu sublabel). */
  installsMods?: boolean;
  /** The `.mrpack` download, when the active pack supports one-click import. */
  packDownloadHref?: string | null;
  /** Where the step-by-step manual path lives. Same-page anchors welcome. */
  installGuideHref?: string | null;
  /** Where to get the desktop launcher (the Atlas download page). */
  launcherDownloadHref?: string;
  size?: "md" | "lg";
  menuAlign?: "start" | "end";
  /** Stretch to fill the container: the Play segment grows, the chevron stays. */
  block?: boolean;
  className?: string;
}) {
  const [showGetLauncher, setShowGetLauncher] = useState(false);
  // One detection cycle at a time; a real hand-off (or a repeat click) resets it.
  const detecting = useRef(false);
  const playHref = requiresHandoffToken
    ? `/launcher/play/${encodeURIComponent(loadoutId)}`
    : buildPlayUri({ beaconOrigin, loadoutId });

  const detectLauncher = () => {
    if (!launcherDownloadHref || detecting.current) return;
    detecting.current = true;
    let timer = 0;
    const cleanup = () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onBackground);
      window.removeEventListener("blur", onBackground);
      window.removeEventListener("pagehide", onBackground);
    };
    // The reliable signal is the tab going hidden when the launcher
    // foregrounds; blur/pagehide corroborate. Any of them means a handler
    // took the link, so cancel the pending reveal.
    const onBackground = () => {
      if (document.visibilityState === "hidden" || !document.hasFocus()) {
        detecting.current = false;
        cleanup();
      }
    };
    document.addEventListener("visibilitychange", onBackground);
    window.addEventListener("blur", onBackground);
    window.addEventListener("pagehide", onBackground);
    timer = window.setTimeout(() => {
      // Still foregrounded after the grace period → nothing handled the
      // scheme. Surface the download link instead of a silent no-op.
      detecting.current = false;
      cleanup();
      setShowGetLauncher(true);
    }, HANDOFF_GRACE_MS);
  };

  return (
    <div className={cn("flex flex-col items-stretch gap-1.5", className)}>
      <div className={cn("items-stretch", block ? "flex w-full" : "inline-flex")}>
        <Button
          asChild
          size={size}
          className={cn("rounded-r-none", block && "flex-1")}
        >
          <a href={playHref} onClick={detectLauncher}>
            <Rocket />
            Play
          </a>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size={size}
              aria-label="More ways to play"
              className={cn(
                "shrink-0 rounded-l-none border-l-0 px-2.5",
                "before:pointer-events-none before:absolute before:inset-y-1.5 before:left-0 before:w-px before:bg-primary-foreground/25",
              )}
            >
              <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align={menuAlign} className="w-72">
            <DropdownMenuLabel>Ways to play</DropdownMenuLabel>
            <DropdownMenuItem asChild>
              <a href={playHref} onClick={detectLauncher}>
                <PlayMenuRow
                  icon={<Rocket aria-hidden className="size-4" />}
                  title="Open in Beacon Launcher"
                  description={
                    installsMods
                      ? "One click — installs the mods, then launches."
                      : "One click — installs the right client, then launches."
                  }
                />
              </a>
            </DropdownMenuItem>
            {packDownloadHref ? (
              <DropdownMenuItem asChild>
                <a href={packDownloadHref} download>
                  <PlayMenuRow
                    icon={<FileDown aria-hidden className="size-4" />}
                    title="Download the modpack"
                    description=".mrpack for Prism, Modrinth App, and friends."
                  />
                </a>
              </DropdownMenuItem>
            ) : null}
            {installGuideHref ? (
              <DropdownMenuItem asChild>
                <Link href={installGuideHref}>
                  <PlayMenuRow
                    icon={<BookOpenText aria-hidden className="size-4" />}
                    title="Manual setup guide"
                    description="Step-by-step instructions for any launcher."
                  />
                </Link>
              </DropdownMenuItem>
            ) : null}
            {launcherDownloadHref ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <a
                    href={launcherDownloadHref}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <PlayMenuRow
                      icon={<Download aria-hidden className="size-4" />}
                      title="Get the Beacon Launcher"
                      description="Free — macOS & Windows."
                    />
                  </a>
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {showGetLauncher && launcherDownloadHref ? (
        <span className="text-xs leading-relaxed text-text-faint">
          Launcher didn&apos;t open?{" "}
          <a
            href={launcherDownloadHref}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-text-secondary underline-offset-4 hover:text-foreground hover:underline"
          >
            Get the Beacon Launcher →
          </a>
        </span>
      ) : null}
    </div>
  );
}

// Two-line menu entry: icon slot, then title over a quiet one-line summary.
// The slot keeps the inventory-bevel look so the menu reads as game UI.
function PlayMenuRow({
  icon,
  title,
  description,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <span className="flex min-w-0 items-start gap-2.5 py-0.5">
      <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-block border border-border-strong bg-secondary/50 text-text-secondary shadow-(--shadow-block-sm)">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">
          {title}
        </span>
        <span className="mt-0.5 block text-xs leading-snug text-text-faint">
          {description}
        </span>
      </span>
    </span>
  );
}

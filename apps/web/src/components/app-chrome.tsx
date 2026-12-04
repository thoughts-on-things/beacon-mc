import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { activeClientPackSummary } from "@/lib/client-pack";
import { beaconVersionLabel } from "@/lib/beacon-version";
import { getReleaseStatusSafe } from "@/lib/release-status";
import { getServerInfo } from "@/lib/server-info";
import type { CurrentUser } from "@/lib/session";
import type { JoinInstructionsModel } from "@/lib/join-access-policy";
import { db } from "@/db/client";
import { signOut } from "@/lib/actions/session";
import { cn } from "@thoughts-on-things/beacon-ui";
import { ServerStatusPill } from "@/components/server-status-pill";
import { BrandMark } from "@/components/brand-mark";
import { JoinOverlay } from "@/components/join-overlay";
import { ChatBubble, ChatHeaderButton } from "@/components/chat-bubble";
import {
  HubMobileNav,
  HubSidebar,
  type HubSidebarData,
} from "@/components/hub-sidebar";

/**
 * Player-Hub surfaces. Kept as a loose hint for callers; the sidebar derives
 * the active item from the pathname, so this is no longer load-bearing.
 */
type Surface =
  | "home"
  | "map"
  | "chat"
  | "today"
  | "chronicle"
  | "leaderboards"
  | "players"
  | "downloads";

interface AppChromeProps {
  me: CurrentUser;
  active?: Surface;
  children: ReactNode;
  /** When true, the page renders edge-to-edge (no max-width container, no padding). */
  compact?: boolean;
  actions?: ReactNode;
  /**
   * When provided, a global "Connect" affordance appears in the header so
   * approved players can grab the server address from anywhere.
   */
  joinModel?: JoinInstructionsModel;
}

/**
 * The player Hub shell: a lighter sibling of the operator console. A fixed left
 * rail (explore nav + server identity + account) beside a scrolling content
 * column under a slim top-bar. Admins get the Hub ↔ Console switch in the rail.
 */
export async function AppChrome({
  me,
  children,
  compact = false,
  actions,
  joinModel,
}: AppChromeProps) {
  const isAdmin = me.profile.role === "admin";
  // Surface an attention dot on the Console switch when a newer release waits.
  const releaseStatus = isAdmin ? await getReleaseStatusSafe(me) : null;
  const updateAvailable = releaseStatus?.updateAvailable ?? false;
  const info = getServerInfo();
  const beaconVersion = beaconVersionLabel();
  // The install guide + Connect mod step only surface once the active loadout
  // has a configured client pack: no pack, no mod copy anywhere.
  const clientPack = activeClientPackSummary(db);
  const hasModProfile = clientPack !== null;
  const isApproved = me.profile.status === "approved";
  const chatViewer = isApproved
    ? {
        userId: me.session.user.id,
        role: me.profile.role,
        displayName: me.profile.mcUsername ?? me.session.user.name,
        mcUsername: me.profile.mcUsername,
      }
    : null;

  const sidebarData: HubSidebarData = {
    isAdmin,
    versionLabel: info.versionLabel,
    beaconVersion,
    address: info.address,
    updateAvailable,
    hasModProfile,
    account: {
      name: me.session.user.name,
      mcUsername: me.profile.mcUsername,
      mcUuid: me.profile.mcUuid,
      role: me.profile.role,
      hasModProfile,
    },
    signOutAction: signOut,
  };

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <HubSidebar {...sidebarData} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-border bg-background/85 px-4 backdrop-blur-xl supports-[backdrop-filter]:bg-background/65 sm:h-16 sm:px-6">
          <HubMobileNav {...sidebarData} />
          <ServerStatusPill isAdmin={isAdmin} />
          <div className="ml-auto flex items-center gap-2">
            {actions}
            {chatViewer ? <ChatHeaderButton /> : null}
            {joinModel ? (
              <JoinOverlay joinModel={joinModel} clientPack={clientPack} />
            ) : null}
          </div>
        </header>
        <main
          className={cn(
            "flex-1",
            compact ? "min-h-0" : "px-4 py-6 sm:px-6 sm:py-7 lg:px-8",
          )}
        >
          {compact ? (
            children
          ) : (
            <div className="mx-auto w-full max-w-[1400px]">{children}</div>
          )}
        </main>
      </div>
      {chatViewer ? <ChatBubble viewer={chatViewer} /> : null}
    </div>
  );
}

interface AuthShellProps {
  eyebrow?: string;
  title: string;
  description: ReactNode;
  children: ReactNode;
  badge?: string;
}

export function AuthShell({
  eyebrow,
  title,
  description,
  children,
  badge = "private server",
}: AuthShellProps) {
  return (
    // A centred card on the shared pixel-grid backdrop: the same surface the
    // /join ticket sits on. `my-auto` keeps it centred on tall screens yet
    // lets it scroll into reach when the viewport is short.
    <main className="app-bg flex min-h-dvh flex-col items-center justify-center px-5 py-8 sm:px-6 sm:py-10">
      <div className="animate-fade-in-scale my-auto w-[min(100%,30rem)] rounded-block border-2 border-border-strong bg-card p-6 shadow-(--shadow-block-md) sm:p-8">
        <div>
          <BrandMark badge={badge} size={36} />
        </div>
        {eyebrow ? (
          <p className="mt-7 inline-flex items-center gap-1.5 rounded-block border border-primary/40 bg-primary/10 px-2.5 py-1 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-accent-foreground shadow-(--shadow-block-sm)">
            <Sparkles className="size-3.5 text-primary" aria-hidden />
            {eyebrow}
          </p>
        ) : null}
        <h1 className="mt-3 font-display text-3xl font-semibold leading-[1.05] text-balance text-foreground sm:text-4xl">
          {title}
        </h1>
        <div className="mt-3 text-sm leading-relaxed text-pretty text-muted-foreground">
          {description}
        </div>
        <div className="mt-7">{children}</div>
      </div>
    </main>
  );
}

export { PageHeader } from "@thoughts-on-things/beacon-ui";

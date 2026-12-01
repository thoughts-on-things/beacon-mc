import type { ReactNode } from "react";

import { activeClientPackSummary } from "@/lib/client-pack";
import { beaconVersionLabel } from "@/lib/beacon-version";
import { getReleaseStatusSafe } from "@/lib/release-status";
import type { CurrentUser } from "@/lib/session";
import type { JoinInstructionsModel } from "@/lib/join-access-policy";
import type { ServerInfo } from "@/lib/server-info";
import { db } from "@/db/client";
import { signOut } from "@/lib/actions/session";
import { ServerStatusPill } from "@/components/server-status-pill";
import { JoinOverlay } from "@/components/join-overlay";
import { ChatBubble, ChatHeaderButton } from "@/components/chat-bubble";
import {
  ConsoleMobileNav,
  ConsoleSidebar,
  type ConsoleSidebarData,
} from "@/components/console-sidebar";

interface ConsoleShellProps {
  me: CurrentUser;
  serverInfo: ServerInfo;
  joinModel?: JoinInstructionsModel;
  children: ReactNode;
}

/**
 * The operator console shell: a fixed left rail (grouped nav + server identity
 * + account) beside a scrolling content column under a slim status top-bar.
 * Replaces the shared top-nav `AppChrome` for the `(admin)` route group; the
 * player Hub keeps its own lighter shell.
 */
export async function ConsoleShell({
  me,
  serverInfo,
  joinModel,
  children,
}: ConsoleShellProps) {
  // Badge the Updates nav item when a newer release exists.
  const releaseStatus = await getReleaseStatusSafe(me);
  const beaconVersion = beaconVersionLabel();
  // The install guide + Connect mod step only surface once the active loadout
  // has a configured client pack.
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

  const sidebarData: ConsoleSidebarData = {
    versionLabel: serverInfo.versionLabel,
    beaconVersion,
    address: serverInfo.address,
    updateAvailable: releaseStatus?.updateAvailable ?? false,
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
      <ConsoleSidebar {...sidebarData} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-border bg-background/85 px-4 backdrop-blur-xl supports-[backdrop-filter]:bg-background/65 sm:h-16 sm:px-6">
          <ConsoleMobileNav {...sidebarData} />
          <ServerStatusPill isAdmin />
          <div className="ml-auto flex items-center gap-2">
            {chatViewer ? <ChatHeaderButton /> : null}
            {joinModel ? (
              <JoinOverlay joinModel={joinModel} clientPack={clientPack} />
            ) : null}
          </div>
        </header>
        <main className="flex-1 px-4 py-6 sm:px-6 sm:py-7 lg:px-8">
          <div className="mx-auto w-full max-w-[1400px]">{children}</div>
        </main>
      </div>
      {chatViewer ? <ChatBubble viewer={chatViewer} /> : null}
    </div>
  );
}

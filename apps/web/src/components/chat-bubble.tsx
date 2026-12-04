"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { MessageSquare } from "lucide-react";

import { Button, Skeleton, cn } from "@thoughts-on-things/beacon-ui";
import type { ChatPage } from "@beacon/shared/chat";
import { usePoll } from "@/lib/use-poll";
import { readChatLastSeen, writeChatLastSeen } from "@/lib/chat-last-seen";
import type { ChatRoomViewer } from "@/components/chat-room";
import {
  CHAT_UNREAD_CAP,
  chatTriggerLabel,
  chatUnreadBadge,
  preloadChatPanel,
  setChatOpen,
  setChatUnread,
  useChatBubble,
} from "@/components/chat-bubble-store";

const UNREAD_POLL_MS = 12_000;

// The room (and motion/react with it) is a separate chunk fetched on open,
// or on hover/focus intent just before, so a closed bubble costs every page
// only this file.
const ChatBubblePanel = dynamic(() => import("@/components/chat-bubble-panel"), {
  ssr: false,
  loading: PanelFallback,
});

// Floating bottom-right chat: modeled on Intercom/Crisp. The panel is
// non-modal: no backdrop, the rest of the app stays clickable so users on the
// map can keep panning while chatting. ESC closes; clicking outside doesn't,
// because that would defeat the point of staying out of the way. On phones the
// floating bubble is hidden (it would cover page CTAs) and `ChatHeaderButton`
// opens the same panel from the top bar.
export function ChatBubble({ viewer }: { viewer: ChatRoomViewer }) {
  const onChatPage = usePathname() === "/chat";
  const { open, unread } = useChatBubble();
  const panelRef = React.useRef<HTMLDivElement>(null);
  const returnFocusRef = React.useRef<HTMLElement | null>(null);

  // Leaving for /chat (the panel's own "full page" link) closes the panel.
  React.useEffect(() => {
    if (onChatPage) setChatOpen(false);
  }, [onChatPage]);

  // Move focus into the panel on open; hand it back to the trigger on close.
  React.useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    panel?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setChatOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // The panel has unmounted by now, so focus that was inside it fell back
      // to <body>. Focus the user moved elsewhere stays put.
      const active = document.activeElement;
      if (!active || active === document.body || panel?.contains(active)) {
        returnFocusRef.current?.focus();
      }
    };
  }, [open]);

  // Unread poller. Only runs when the room isn't visible: panel closed AND
  // not on /chat (and, via usePoll, only while the tab is foregrounded).
  // Counts messages newer than the last-seen cursor in localStorage
  // (ChatRoom keeps that cursor fresh whenever it is mounted).
  usePoll(
    async () => {
      try {
        const seen = readChatLastSeen();
        const params = new URLSearchParams({ limit: String(CHAT_UNREAD_CAP + 1) });
        if (seen) {
          params.set("afterAt", seen.createdAt);
          params.set("afterId", seen.id);
        }
        const res = await fetch(`/api/chat?${params}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const page = (await res.json()) as ChatPage;
        if (!seen) {
          writeChatLastSeen(page.messages[0]);
          setChatUnread(0);
          return;
        }
        const fresh = page.messages.filter(
          (m) => !(m.source === "web" && m.authorUserId === viewer.userId),
        );
        setChatUnread(Math.min(fresh.length, CHAT_UNREAD_CAP + 1));
      } catch {
        /* offline state surfaces inside the room when open */
      }
    },
    UNREAD_POLL_MS,
    { enabled: !open && !onChatPage, immediate: true },
  );

  if (onChatPage) return null;

  return (
    <div
      data-slot="chat-bubble"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-end px-3 pb-3 sm:px-5 sm:pb-5"
    >
      <div className="relative">
        {open ? (
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Global chat"
            tabIndex={-1}
            className={cn(
              "pointer-events-auto flex flex-col overflow-hidden outline-none",
              "w-[min(calc(100vw-1.5rem),24rem)] h-[min(calc(100dvh-5rem),40rem)] sm:h-[min(calc(100dvh-7rem),40rem)]",
              "rounded-lg border border-border-strong bg-card shadow-(--shadow-lg)",
              "origin-bottom-right animate-in fade-in-0 zoom-in-90 slide-in-from-bottom-4",
              "duration-(--duration-base) ease-(--ease-emphasized) motion-reduce:animate-none",
            )}
          >
            <ChatBubblePanel viewer={viewer} onClose={() => setChatOpen(false)} />
          </div>
        ) : null}

        {/* Bubble: stays mounted under the panel so it fades back in place. */}
        <button
          type="button"
          onClick={() => setChatOpen(!open)}
          onPointerEnter={preloadChatPanel}
          onFocus={preloadChatPanel}
          aria-label={chatTriggerLabel(open, unread)}
          aria-expanded={open}
          tabIndex={open ? -1 : undefined}
          className={cn(
            "absolute bottom-0 right-0 hidden size-14 place-items-center rounded-lg sm:grid",
            "border border-primary/60 gradient-primary text-primary-foreground shadow-(--shadow-block-glow)",
            "transition-[transform,opacity,box-shadow] duration-(--duration-base) ease-(--ease-emphasized)",
            "motion-safe:hover:scale-105 motion-safe:active:scale-95",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            open ? "pointer-events-none scale-75 opacity-0" : "pointer-events-auto",
          )}
        >
          <MessageSquare className="size-6" aria-hidden />
          {!open ? <UnreadBadge unread={unread} className="-right-1.5 -top-1.5" /> : null}
        </button>
      </div>
    </div>
  );
}

/** Phone-only chat trigger for the shell's top bar. */
export function ChatHeaderButton() {
  const onChatPage = usePathname() === "/chat";
  const { open, unread } = useChatBubble();
  if (onChatPage) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={() => setChatOpen(!open)}
      onFocus={preloadChatPanel}
      aria-label={chatTriggerLabel(open, unread)}
      aria-expanded={open}
      className="relative sm:hidden"
    >
      <MessageSquare aria-hidden />
      {!open ? <UnreadBadge unread={unread} className="-right-0.5 -top-0.5" /> : null}
    </Button>
  );
}

function UnreadBadge({ unread, className }: { unread: number; className?: string }) {
  if (unread <= 0) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "absolute grid min-h-5 min-w-5 place-items-center rounded-xs bg-destructive px-1",
        "text-2xs font-semibold leading-none tabular-nums text-destructive-foreground",
        "shadow-[0_0_0_2px_var(--color-background)] animate-in zoom-in-50 fade-in-0 motion-reduce:animate-none",
        className,
      )}
    >
      {chatUnreadBadge(unread)}
    </span>
  );
}

function PanelFallback() {
  return (
    <div className="flex h-full flex-col" aria-busy="true" aria-label="Loading chat">
      <div className="flex items-center gap-2.5 border-b-2 border-border-strong px-4 py-3 sm:px-5">
        <Skeleton className="size-8" />
        <Skeleton className="h-4 w-24" />
      </div>
      <div className="flex flex-1 flex-col justify-end gap-3 p-4">
        <Skeleton className="h-10 w-3/4" />
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-10 w-4/5" />
      </div>
    </div>
  );
}

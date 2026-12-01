"use client";

import * as React from "react";

/**
 * Shared open/unread state for the floating chat. Two triggers drive one
 * panel: the floating bubble (sm+) and the header button (phones, where a
 * floating bubble would sit on top of page CTAs). A tiny external store keeps
 * them in sync without a provider in the server-rendered shell.
 */
type ChatBubbleState = { open: boolean; unread: number };

const SERVER_STATE: ChatBubbleState = { open: false, unread: 0 };
let state = SERVER_STATE;
const listeners = new Set<() => void>();

function update(next: Partial<ChatBubbleState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChatBubble(): ChatBubbleState {
  return React.useSyncExternalStore(
    subscribe,
    () => state,
    () => SERVER_STATE,
  );
}

/** Starts fetching the panel chunk (chat room + motion) ahead of a click. */
export function preloadChatPanel() {
  void import("@/components/chat-bubble-panel");
}

export function setChatOpen(open: boolean) {
  if (open) preloadChatPanel();
  if (open !== state.open) update({ open });
}

export function setChatUnread(unread: number) {
  if (unread !== state.unread) update({ unread });
}

export const CHAT_UNREAD_CAP = 9;

export function chatTriggerLabel(open: boolean, unread: number): string {
  if (open) return "Close chat";
  if (unread <= 0) return "Open chat";
  const count = unread > CHAT_UNREAD_CAP ? `${CHAT_UNREAD_CAP}+` : unread;
  return `Open chat (${count} new)`;
}

export function chatUnreadBadge(unread: number): string {
  return unread > CHAT_UNREAD_CAP ? `${CHAT_UNREAD_CAP}+` : String(unread);
}

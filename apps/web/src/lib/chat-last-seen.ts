import type { ChatMessage } from "@beacon/shared/chat";

/**
 * The viewer's chat read cursor, kept in localStorage. Lives apart from
 * `chat-room.tsx` so the closed chat bubble can count unread messages without
 * pulling the room (and motion) into every page's bundle.
 */
export const CHAT_LAST_SEEN_KEY = "mc-chat:last-seen-cursor";

export type ChatLastSeen = { createdAt: string; id: string };

export function readChatLastSeen(): ChatLastSeen | null {
  try {
    const raw = window.localStorage.getItem(CHAT_LAST_SEEN_KEY);
    return raw ? (JSON.parse(raw) as ChatLastSeen) : null;
  } catch {
    return null;
  }
}

export function writeChatLastSeen(
  msg: Pick<ChatMessage, "createdAt" | "id"> | undefined,
): void {
  if (!msg || msg.id.startsWith("pending-")) return;
  try {
    window.localStorage.setItem(
      CHAT_LAST_SEEN_KEY,
      JSON.stringify({ createdAt: msg.createdAt, id: msg.id }),
    );
  } catch {
    // Some browsers throw on localStorage in private mode: harmless.
  }
}

import "server-only";
import {
  ChatValidationError,
  insertChatMessage,
  listChatMessages,
  sanitizeChatBody,
  softDeleteChatMessage,
  updateChatMessageMeta,
  type ListChatOptions,
} from "@beacon/shared/chat-service";
import type {
  ChatCursor,
  ChatPage,
  ChatWebMeta,
} from "@beacon/shared/chat";
import type { Role } from "@beacon/shared/db";
import { db } from "@/db/client";
import { rpc, RpcError } from "@/lib/rpc";

// The chat service is shared with admin-rpc: both apps point at the same
// sqlite file, so reads and writes go through the same code path. We
// surface a tiny app-shaped wrapper here mostly to centralize types.

export type { ChatMessage, ChatPage, ChatCursor } from "@beacon/shared/chat";

export function listChat(opts: {
  viewerRole: Role;
  limit?: number;
  before?: ChatCursor | null;
  after?: ChatCursor | null;
}): ChatPage {
  return listChatMessages(db, opts satisfies ListChatOptions);
}

export type SendChatArgs = {
  body: string;
  authorDisplayName: string;
  authorUserId: string;
  authorMcUsername: string | null;
};

export type SendChatResult = {
  id: string;
  createdAt: string;
  meta: ChatWebMeta;
};

// Persist first, bridge second. If the bridge fails the message still
// lives in the web room (failed server sends remain visible as failed in
// UI). The meta is updated in place so a page reload shows the same
// bridge state every poller already does. Sanitize once so both the
// persisted body and the in-game `tellraw` payload match exactly.
export async function sendChat(args: SendChatArgs): Promise<SendChatResult> {
  const cleanBody = sanitizeChatBody(args.body);
  const initialMeta: ChatWebMeta = { bridge: "pending" };
  const inserted = insertChatMessage(db, {
    source: "web",
    body: cleanBody,
    authorDisplayName: args.authorDisplayName,
    authorUserId: args.authorUserId,
    authorMcUsername: args.authorMcUsername,
    meta: initialMeta,
  });

  const finalMeta = await bridgeWebMessage({
    body: cleanBody,
    authorDisplayName: args.authorDisplayName,
    authorUserId: args.authorUserId,
    authorMcUsername: args.authorMcUsername,
  });
  updateChatMessageMeta(db, { messageId: inserted.id, meta: finalMeta });

  return { id: inserted.id, createdAt: inserted.createdAt, meta: finalMeta };
}

async function bridgeWebMessage(args: SendChatArgs): Promise<ChatWebMeta> {
  try {
    const result = await rpc.call(
      "chat.bridgeSay",
      {
        body: args.body,
        authorDisplayName: args.authorDisplayName,
        authorMcUsername: args.authorMcUsername,
      },
      { userId: args.authorUserId, requestId: crypto.randomUUID() },
    );
    if (result.bridged) return { bridge: "ok" };
    return { bridge: "failed", bridgeReason: result.reason ?? "internal" };
  } catch (err) {
    // `RpcError` means admin-rpc answered with an error envelope: the
    // verb code ran and threw. A non-`RpcError` (typically `TypeError`
    // from `fetch`) means we never reached admin-rpc, so the upstream
    // service is unavailable.
    const reason = err instanceof RpcError ? "internal" : "unavailable";
    return { bridge: "failed", bridgeReason: reason };
  }
}

export function deleteChat(args: {
  messageId: string;
  byUserId: string;
}): { deleted: boolean } {
  return softDeleteChatMessage(db, args);
}

export { ChatValidationError };

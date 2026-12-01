import type { Role, Status } from "./db/app-schema.js";

export const CHAT_BODY_MAX = 500;

export type ChatSource = "web" | "mc" | "system";

export type ChatAuthorLink = {
  userId: string;
  role: Role;
  status: Status;
};

export type ChatMessage = {
  id: string;
  createdAt: string;
  source: ChatSource;
  // `null` when the row is soft-deleted and the viewer isn't allowed to see
  // the original text. Admin viewers always receive the raw body.
  body: string | null;
  deleted: boolean;
  deletedAt: string | null;
  authorDisplayName: string;
  authorUserId: string | null;
  authorMcUsername: string | null;
  authorLink: ChatAuthorLink | null;
  meta: unknown;
};

// Stored on `web`-source rows in `meta_json`. Lets the UI render a per-message
// indicator for whether the message made it into the in-game chat, and lets
// admin tooling differentiate "wrote to web only" from "fully bridged" rows
// when the server was down. Other meta shapes (system events) live alongside.
export type ChatWebMeta = {
  bridge: "pending" | "ok" | "failed";
  // Present when `bridge: "failed"`. `unavailable` = RCON down,
  // `rate_limited` = per-user throttle hit, `internal` = unexpected error.
  bridgeReason?: "unavailable" | "rate_limited" | "internal";
};

export function readWebMeta(meta: unknown): ChatWebMeta | null {
  if (!meta || typeof meta !== "object") return null;
  const bridge = (meta as { bridge?: unknown }).bridge;
  if (bridge !== "pending" && bridge !== "ok" && bridge !== "failed") return null;
  const reason = (meta as { bridgeReason?: unknown }).bridgeReason;
  const out: ChatWebMeta = { bridge };
  if (reason === "unavailable" || reason === "rate_limited" || reason === "internal") {
    out.bridgeReason = reason;
  }
  return out;
}

export type ChatCursor = {
  createdAt: string;
  id: string;
};

export type ChatPage = {
  messages: ChatMessage[];
  // Cursor for fetching the next older page. `null` when at the start of
  // history. Callers always fetch newest-first; reverse for chronological UI.
  nextCursor: ChatCursor | null;
};

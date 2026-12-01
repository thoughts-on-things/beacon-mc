// Service moved to `@beacon/shared/chat-service` so the web app can call the
// same code path against the same SQLite file. This barrel just re-exports
// for existing admin-rpc callers (chat-ingest, future RCON bridge, tests).
export {
  ChatValidationError,
  insertChatMessage,
  listChatMessages,
  sanitizeChatBody,
  softDeleteChatMessage,
  updateChatMessageMeta,
} from "@beacon/shared/chat-service";
export type {
  InsertChatArgs,
  InsertedChatMessage,
  ListChatOptions,
  SoftDeleteArgs,
  UpdateMetaArgs,
} from "@beacon/shared/chat-service";

// First-party identity & session schema for a Beacon.
//
// Beacon no longer uses Better Auth or any Microsoft/Xbox/Minecraft tokens:
// Atlas brokers Minecraft login and hands Beacon a signed identity assertion
// (see docs/AUTH_BROKER.md). Beacon stores only a minimal local
// account, a first-party server-side session, and (on `user_profile`) the
// verified Minecraft identity + local membership state.
//
// `user.id` is the identity anchor every other table references (user_profile,
// invite_links, invite_uses, audit_log, chat_messages, operations, waypoints),
// so the table name and primary key are preserved across the Better Auth
// removal — only the Microsoft/email/password columns are gone.

import { index, sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  // Display name. Set to the verified Minecraft username on sign-in; there is
  // no separate editable username. No email, password, or Microsoft fields:
  // Beacon identity is the Minecraft UUID, recorded on `user_profile`.
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// First-party session. The browser holds an opaque high-entropy token in an
// HTTP-only cookie; only its SHA-256 is stored here. Every request resolves the
// session by re-hashing the cookie value and checking expiry — so a session can
// be revoked (delete the row) and expires server-side regardless of the cookie.
export const appSession = sqliteTable(
  "app_session",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("app_session_user_id_idx").on(t.userId),
    index("app_session_expires_at_idx").on(t.expiresAt),
  ],
);

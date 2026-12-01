import type { McSyncStatus, Role, Status } from "@beacon/shared/db";

// Plain data; safe to import from server components AND from the Node-side
// seed script (which runs via tsx, not Next, and would throw on `server-only`).
// These accounts only exist when `BEACON_DEBUG_MENU=1`, which is never set in
// production.

/**
 * Canonical persona fixtures for the beacon-dev seeded DB. Five entries
 * cover every (role, status) branch the UI cares about:
 *
 *   admin     — admin / approved             (full access)
 *   player    — player / approved            (standard signed-in player)
 *   pending   — player / pending             (Minecraft login complete, awaiting approval)
 *   fresh     — player / pending, no MC login (legacy/incomplete identity repair)
 *   revoked   — player / revoked             (admin kicked them)
 *
 * The seed script writes one `user` row + `user_profile` row per persona so
 * production reader paths see real data — no `isDevMode()` branches. With
 * Better Auth removed, the debug menu signs in as a persona by minting a
 * first-party session directly for that persona's stable `userId` (no password,
 * no Microsoft round-trip).
 */
export type DebugPersona = {
  /** UI key. */
  key: "admin" | "player" | "pending" | "fresh" | "revoked";
  /** Stable `user.id` the seed writes and the debug menu signs in as. */
  userId: string;
  /** Display name on the user record (`user.name`). */
  name: string;
  role: Role;
  status: Status;
  /** Null for `fresh` — that persona models a legacy row missing Minecraft login. */
  mcUsername: string | null;
  mcSyncStatus: McSyncStatus;
  /** Stable UUID for avatar lookups so dev heads line up with seeded presence/stats. */
  mcUuid: string | null;
};

export const DEBUG_PERSONAS: DebugPersona[] = [
  {
    key: "admin",
    userId: "dev-admin",
    name: "DevAdmin",
    role: "admin",
    status: "approved",
    mcUsername: "DevAdmin",
    mcSyncStatus: "synced",
    mcUuid: "00000000-0000-0000-0000-000000000001",
  },
  {
    key: "player",
    userId: "dev-player",
    name: "DevPlayer",
    role: "player",
    status: "approved",
    mcUsername: "DevPlayer",
    mcSyncStatus: "synced",
    mcUuid: "00000000-0000-0000-0000-000000000002",
  },
  {
    key: "pending",
    userId: "dev-pending",
    name: "DevPending",
    role: "player",
    status: "pending",
    mcUsername: "DevPending",
    mcSyncStatus: "pending",
    mcUuid: "00000000-0000-0000-0000-000000000003",
  },
  {
    key: "fresh",
    userId: "dev-fresh",
    name: "DevFresh",
    role: "player",
    status: "pending",
    mcUsername: null,
    mcSyncStatus: "pending",
    mcUuid: null,
  },
  {
    key: "revoked",
    userId: "dev-revoked",
    name: "DevRevoked",
    role: "player",
    status: "revoked",
    mcUsername: "DevRevoked",
    mcSyncStatus: "pending",
    mcUuid: "00000000-0000-0000-0000-000000000005",
  },
];

/**
 * Stable invite-code fixtures seeded for the debug menu's "join" buttons.
 * Exercises the three meaningful join shapes (auto-approve, manual
 * review, expired) without an admin having to mint a fresh invite each
 * boot.
 */
export type DebugInvite = {
  id: string;
  code: string;
  chipLabel: string;
  note: string;
  approvalMode: "manual" | "auto_approve";
  expired: boolean;
};

export const DEBUG_INVITES: DebugInvite[] = [
  {
    id: "debug-invite-auto",
    code: "A2C4D6E",
    chipLabel: "join:auto",
    note: "Debug: auto-approve invite",
    approvalMode: "auto_approve",
    expired: false,
  },
  {
    id: "debug-invite-manual",
    code: "F3G5H7J",
    chipLabel: "join:manual",
    note: "Debug: manual-approval invite",
    approvalMode: "manual",
    expired: false,
  },
  {
    id: "debug-invite-expired",
    code: "K4L6M8N",
    chipLabel: "join:expired",
    note: "Debug: expired invite",
    approvalMode: "manual",
    expired: true,
  },
];

"use server";

import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { user, userProfile } from "@beacon/shared/db";
import { db } from "../../db/client";
import { requireAdmin } from "../auth-guards";
import { writeAudit } from "../audit";
import { rpc, RpcError } from "../rpc";

export type PeopleActionResult =
  | { ok: true }
  | { ok: false; error: string };

// Triggers the reconciler so a status change takes effect on the server
// immediately. Best-effort: approval/revocation is a DB fact that holds even
// if the Minecraft server is down — the periodic reconciler converges later.
async function nudgeReconcile(actorUserId: string): Promise<void> {
  try {
    await rpc.call("allowlist.reconcile", {}, {
      userId: actorUserId,
      requestId: crypto.randomUUID(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[people] allowlist.reconcile nudge failed (deferred): ${msg}`);
  }
}

// Op intent follows admin role: a role change (promote/demote/revoke) or an
// op opt-out toggle changes who should be a server operator. Nudge the op
// reconciler so it converges immediately. Best-effort, like the allowlist nudge.
async function nudgeOpReconcile(actorUserId: string): Promise<void> {
  try {
    await rpc.call("ops.reconcile", {}, {
      userId: actorUserId,
      requestId: crypto.randomUUID(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[people] ops.reconcile nudge failed (deferred): ${msg}`);
  }
}

export async function approveUser(
  _state: PeopleActionResult | null,
  formData: FormData,
): Promise<PeopleActionResult> {
  const me = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return peopleError(me.session.user.id, "people.approve", "missing userId");

  const rows = db
    .select({
      name: user.name,
      mcUsername: userProfile.mcUsername,
      mcUuid: userProfile.mcUuid,
    })
    .from(user)
    .leftJoin(userProfile, eq(userProfile.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1)
    .all();
  const profile = rows[0];
  const args = { targetUserId: userId, targetName: profile?.name ?? null };
  if (!profile) return peopleError(me.session.user.id, "people.approve", "user not found", args);
  if (!profile.mcUsername || !profile.mcUuid) {
    return peopleError(
      me.session.user.id,
      "people.approve",
      "user needs Minecraft login",
      args,
    );
  }

  // Approval is a DB decision; the reconciler owns getting the name onto the
  // server. Reset sync state to "pending" so it re-evaluates from scratch
  // (clearing any stale "invalid" from a prior name).
  db.update(userProfile)
    .set({
      status: "approved",
      mcSyncStatus: "pending",
      mcSyncDetail: null,
      updatedAt: new Date(),
    })
    .where(eq(userProfile.userId, userId))
    .run();

  writeAudit({
    actorUserId: me.session.user.id,
    verb: "people.approve",
    args,
    status: "ok",
    summary: `${profile.name} approved`,
  });

  await nudgeReconcile(me.session.user.id);

  revalidatePath("/admin/people");
  return { ok: true };
}

export async function revokeUser(
  _state: PeopleActionResult | null,
  formData: FormData,
): Promise<PeopleActionResult> {
  const me = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return peopleError(me.session.user.id, "people.revoke", "missing userId");
  if (userId === me.session.user.id) {
    return peopleError(
      me.session.user.id,
      "people.revoke",
      "cannot revoke yourself",
      { targetUserId: userId },
    );
  }

  const target = loadPerson(userId);
  const args = { targetUserId: userId, targetName: target?.name ?? null };
  if (!target) return peopleError(me.session.user.id, "people.revoke", "user not found", args);
  if (target.role === "admin" && approvedAdminCount() <= 1) {
    return peopleError(
      me.session.user.id,
      "people.revoke",
      "cannot revoke the last admin",
      args,
    );
  }

  // Flip to revoked; the reconciler removes the now-unapproved name from the
  // server on the nudge below (or the next tick if the server is down).
  db.update(userProfile)
    .set({ status: "revoked", updatedAt: new Date() })
    .where(eq(userProfile.userId, userId))
    .run();

  writeAudit({
    actorUserId: me.session.user.id,
    verb: "people.revoke",
    args,
    status: "ok",
    summary: `${target.name} revoked`,
  });

  await nudgeReconcile(me.session.user.id);
  // A revoked admin is no longer an intended operator — deop them too.
  await nudgeOpReconcile(me.session.user.id);

  revalidatePath("/admin/people");
  return { ok: true };
}

export async function promoteUserToAdmin(
  _state: PeopleActionResult | null,
  formData: FormData,
): Promise<PeopleActionResult> {
  const me = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return peopleError(me.session.user.id, "people.promote_admin", "missing userId");

  const target = loadPerson(userId);
  const args = { targetUserId: userId, targetName: target?.name ?? null };
  if (!target) {
    return peopleError(me.session.user.id, "people.promote_admin", "user not found", args);
  }
  if (target.role === "admin") return { ok: true };
  if (target.status !== "approved") {
    return peopleError(
      me.session.user.id,
      "people.promote_admin",
      "only approved players can be made admin",
      args,
    );
  }
  if (!target.mcUsername || !target.mcUuid) {
    return peopleError(
      me.session.user.id,
      "people.promote_admin",
      "user needs Minecraft login",
      args,
    );
  }

  db.update(userProfile)
    .set({ role: "admin", updatedAt: new Date() })
    .where(eq(userProfile.userId, userId))
    .run();

  writeAudit({
    actorUserId: me.session.user.id,
    verb: "people.promote_admin",
    args,
    status: "ok",
    summary: `${target.name} made admin`,
  });

  // A new admin becomes an intended operator — converge their op now.
  await nudgeOpReconcile(me.session.user.id);

  revalidatePath("/admin/people");
  return { ok: true };
}

export async function demoteUserToPlayer(
  _state: PeopleActionResult | null,
  formData: FormData,
): Promise<PeopleActionResult> {
  const me = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return peopleError(me.session.user.id, "people.demote_admin", "missing userId");
  if (userId === me.session.user.id) {
    return peopleError(
      me.session.user.id,
      "people.demote_admin",
      "cannot remove your own admin role",
      { targetUserId: userId },
    );
  }

  const target = loadPerson(userId);
  const args = { targetUserId: userId, targetName: target?.name ?? null };
  if (!target) {
    return peopleError(me.session.user.id, "people.demote_admin", "user not found", args);
  }
  if (target.role !== "admin") return { ok: true };
  if (approvedAdminCount() <= 1) {
    return peopleError(
      me.session.user.id,
      "people.demote_admin",
      "cannot remove the last admin",
      args,
    );
  }

  db.update(userProfile)
    .set({ role: "player", updatedAt: new Date() })
    .where(eq(userProfile.userId, userId))
    .run();

  writeAudit({
    actorUserId: me.session.user.id,
    verb: "people.demote_admin",
    args,
    status: "ok",
    summary: `${target.name} changed to player`,
  });

  // No longer an admin — the op reconciler will deop them.
  await nudgeOpReconcile(me.session.user.id);

  revalidatePath("/admin/people");
  return { ok: true };
}

// Toggles an admin's in-game operator opt-out. Admins are operators by default;
// this lets one opt out (they play survival legit) without giving up web-admin
// powers. Only admins are eligible, so the control is admin-only here too. The
// op reconciler converges ops.json to the new intent on the nudge below.
export async function setOperatorOptOut(
  _state: PeopleActionResult | null,
  formData: FormData,
): Promise<PeopleActionResult> {
  const me = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  const optOut = String(formData.get("optOut") ?? "") === "true";
  if (!userId) {
    return peopleError(me.session.user.id, "people.set_operator", "missing userId");
  }

  const target = loadPerson(userId);
  const args = { targetUserId: userId, targetName: target?.name ?? null, optOut };
  if (!target) {
    return peopleError(me.session.user.id, "people.set_operator", "user not found", args);
  }
  if (target.role !== "admin") {
    return peopleError(
      me.session.user.id,
      "people.set_operator",
      "only admins can be in-game operators",
      args,
    );
  }
  if (!target.mcUsername || !target.mcUuid) {
    return peopleError(
      me.session.user.id,
      "people.set_operator",
      "user needs Minecraft login",
      args,
    );
  }

  // Reset op sync to "pending" so the reconciler re-evaluates from scratch; it
  // is the only writer that asserts "synced".
  db.update(userProfile)
    .set({
      mcOpOptOut: optOut,
      mcOpSyncStatus: "pending",
      updatedAt: new Date(),
    })
    .where(eq(userProfile.userId, userId))
    .run();

  writeAudit({
    actorUserId: me.session.user.id,
    verb: "people.set_operator",
    args,
    status: "ok",
    summary: `${target.name} ${optOut ? "opted out of" : "set as"} in-game operator`,
  });

  await nudgeOpReconcile(me.session.user.id);

  revalidatePath("/admin/people");
  return { ok: true };
}

// Manual "force re-sync" escape hatch for admins. The allowlist self-heals on a
// timer and on every approve/revoke/rename/server-boot, so this is rarely
// needed — it just runs the same reconciler on demand and reports what it did.
export type ReconcileResult =
  | {
      ok: true;
      serverReachable: boolean;
      added: number;
      removed: number;
      synced: number;
      invalid: number;
    }
  | { ok: false; error: string };

export async function reconcileAllowlist(): Promise<ReconcileResult> {
  const me = await requireAdmin();
  try {
    const summary = await rpc.call("allowlist.reconcile", {}, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/people");
    return {
      ok: true,
      serverReachable: summary.serverReachable,
      added: summary.added,
      removed: summary.removed,
      synced: summary.synced,
      invalid: summary.invalid,
    };
  } catch (err) {
    const msg = err instanceof RpcError
      ? `${err.code}: ${err.message}`
      : err instanceof Error
        ? err.message
        : String(err);
    return { ok: false, error: `reconcile failed: ${msg}` };
  }
}

function loadPerson(userId: string): {
  name: string;
  role: string;
  status: string;
  mcUsername: string | null;
  mcUuid: string | null;
} | null {
  const row = db
    .select({
      name: user.name,
      role: userProfile.role,
      status: userProfile.status,
      mcUsername: userProfile.mcUsername,
      mcUuid: userProfile.mcUuid,
    })
    .from(user)
    .leftJoin(userProfile, eq(userProfile.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1)
    .all()[0] ?? null;
  if (!row) return null;
  return {
    name: row.name,
    role: row.role ?? "player",
    status: row.status ?? "pending",
    mcUsername: row.mcUsername,
    mcUuid: row.mcUuid,
  };
}

function approvedAdminCount(): number {
  const row = db
    .select({ count: sql<number>`COUNT(*)` })
    .from(userProfile)
    .where(and(eq(userProfile.role, "admin"), eq(userProfile.status, "approved")))
    .all()[0];
  return row?.count ?? 0;
}

function peopleError(
  actorUserId: string,
  verb: string,
  error: string,
  args?: unknown,
): PeopleActionResult {
  writeAudit({
    actorUserId,
    verb,
    args,
    status: "error",
    summary: error,
  });
  return { ok: false, error };
}

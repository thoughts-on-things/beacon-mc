"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { inviteLinks } from "@beacon/shared/db";
import { db } from "../../db/client";
import { requireAdmin } from "../auth-guards";
import { writeAudit } from "../audit";
import {
  buildInviteUrl,
  parseApprovalMode,
  parseExpiration,
  parseLabel,
  parseMaxUses,
} from "../invite-policy";
import { createInviteCode, formatInviteCode, hashInviteCode } from "../invite-tokens";

export type InviteActionState =
  | { ok: true; inviteCode: string; inviteUrl: string; message: string }
  | { ok: false; error: string };

export type InviteCodeState =
  | { ok: true; inviteCode: string; inviteUrl: string }
  | { ok: false; error: string };

export async function createInvite(
  _state: InviteActionState,
  formData: FormData,
): Promise<InviteActionState> {
  const me = await requireAdmin();
  const approvalMode = parseApprovalMode(formData.get("approvalMode"));
  const maxUses = parseMaxUses(formData.get("maxUses"));
  const expiresAt = parseExpiration(formData.get("expiresInDays"));
  const label = parseLabel(formData.get("label"));

  if (!approvalMode) {
    return auditError(me.session.user.id, "invite.create", "invalid approval mode");
  }
  if (!maxUses) {
    return auditError(me.session.user.id, "invite.create", "invalid max uses");
  }
  if (expiresAt === undefined) {
    return auditError(me.session.user.id, "invite.create", "invalid expiration");
  }

  const args = { label, maxUses, expiresAt, approvalMode };

  const code = createInviteCode();
  const id = randomUUID();
  db.insert(inviteLinks)
    .values({
      id,
      credentialHash: hashInviteCode(code),
      label,
      maxUses,
      useCount: 0,
      expiresAt,
      createdByUserId: me.session.user.id,
      approvalMode,
      revokedAt: null,
      createdAt: new Date(),
    })
    .run();

  const baseUrl = process.env.PUBLIC_APP_URL!;
  const inviteCode = formatInviteCode(code);
  const inviteUrl = buildInviteUrl(baseUrl, inviteCode);

  writeAudit({
    actorUserId: me.session.user.id,
    verb: "invite.create",
    args,
    status: "ok",
    summary: `invite code created${label ? ` (${label})` : ""}`,
  });

  revalidatePath("/admin/invites");
  return { ok: true, inviteCode, inviteUrl, message: "Invite created" };
}

export async function revokeInvite(formData: FormData): Promise<void> {
  const me = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  db.update(inviteLinks)
    .set({ revokedAt: new Date() })
    .where(eq(inviteLinks.id, id))
    .run();
  writeAudit({
    actorUserId: me.session.user.id,
    verb: "invite.revoke",
    args: { id },
    status: "ok",
    summary: `invite ${id} revoked`,
  });
  revalidatePath("/admin/invites");
}

export async function rotateInviteCode(
  id: string,
): Promise<InviteCodeState> {
  const me = await requireAdmin();
  const rows = db
    .select()
    .from(inviteLinks)
    .where(eq(inviteLinks.id, id))
    .limit(1)
    .all();
  const invite = rows[0];
  const args = { id };

  if (!invite) {
    writeAudit({
      actorUserId: me.session.user.id,
      verb: "invite.code.rotate",
      args,
      status: "error",
      summary: "invite not found",
    });
    return { ok: false, error: "invite not found" };
  }
  if (
    invite.revokedAt ||
    invite.useCount >= invite.maxUses ||
    (invite.expiresAt && invite.expiresAt.getTime() <= Date.now())
  ) {
    writeAudit({
      actorUserId: me.session.user.id,
      verb: "invite.code.rotate",
      args,
      status: "error",
      summary: "invite is revoked, expired, or used up",
    });
    return { ok: false, error: "invite is revoked, expired, or used up" };
  }

  const code = createInviteCode();
  db.update(inviteLinks)
    .set({ credentialHash: hashInviteCode(code) })
    .where(eq(inviteLinks.id, id))
    .run();

  const inviteCode = formatInviteCode(code);
  const inviteUrl = buildInviteUrl(process.env.PUBLIC_APP_URL!, inviteCode);
  writeAudit({
    actorUserId: me.session.user.id,
    verb: "invite.code.rotate",
    args,
    status: "ok",
    summary: "invite code rotated",
  });
  revalidatePath("/admin/invites");
  return { ok: true, inviteCode, inviteUrl };
}

function auditError(
  actorUserId: string,
  verb: string,
  error: string,
  args?: unknown,
): InviteActionState {
  writeAudit({
    actorUserId,
    verb,
    args,
    status: "error",
    summary: error,
  });
  return { ok: false, error };
}

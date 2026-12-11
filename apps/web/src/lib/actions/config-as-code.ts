"use server";

import { revalidatePath } from "next/cache";

import { requireAdmin } from "../auth-guards";
import { API_TOKEN_SCOPES, mintApiToken, revokeApiToken, type ApiTokenScope } from "../api-token";
import { writeAudit } from "../audit";
import { rpc } from "../rpc";
import { actionErrorMessage } from "./_shared";

// Admin → Config as code: API tokens and handing managed sections back to the
// dashboard. Every action re-resolves the admin; nothing about who acts is
// taken from the form.

const PAGE = "/admin/config";
const EXPIRY_DAYS = new Set([0, 30, 90, 365]);

export type MintApiTokenResult =
  | { ok: true; token: string; label: string }
  | { ok: false; error: string };

export async function createApiToken(
  _prev: MintApiTokenResult | null,
  formData: FormData,
): Promise<MintApiTokenResult> {
  const me = await requireAdmin();
  const label = String(formData.get("label") ?? "").trim();
  const days = Number(formData.get("expiresInDays") ?? 0);
  if (!EXPIRY_DAYS.has(days)) return { ok: false, error: "Pick an expiry from the list." };
  const scope = String(formData.get("scope") ?? "admin") as ApiTokenScope;
  if (!API_TOKEN_SCOPES.includes(scope)) return { ok: false, error: "Pick an access level from the list." };
  try {
    const minted = mintApiToken(me.session.user.id, { label, expiresInDays: days || null, scope });
    writeAudit({
      actorUserId: me.session.user.id,
      verb: "apiTokens.create",
      args: { id: minted.id, label, scope, expiresInDays: days || null },
      status: "ok",
    });
    revalidatePath(PAGE);
    // The only time the token exists in the clear.
    return { ok: true, token: minted.token, label };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err) };
  }
}

export type SimpleResult = { ok: boolean; error?: string };

export async function deleteApiToken(
  _prev: SimpleResult | null,
  formData: FormData,
): Promise<SimpleResult> {
  const me = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return { ok: false, error: "Nothing to revoke." };
  const removed = revokeApiToken(id);
  writeAudit({
    actorUserId: me.session.user.id,
    verb: "apiTokens.revoke",
    args: { id },
    status: removed ? "ok" : "error",
    summary: removed ? undefined : "already revoked",
  });
  revalidatePath(PAGE);
  return removed ? { ok: true } : { ok: false, error: "That token was already revoked." };
}

/** Take every managed section back into the dashboard. The next apply of a
 *  file that still lists them locks them again. */
export async function releaseManagedSections(
  _prev: SimpleResult | null,
  _formData: FormData,
): Promise<SimpleResult> {
  void _formData;
  const me = await requireAdmin();
  try {
    await rpc.call(
      "config.managed.set",
      { sections: [], source: null },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin", "layout");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err) };
  }
}

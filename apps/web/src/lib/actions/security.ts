"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage, isRedirectError } from "./_shared";

export type SecurityActionResult = { ok: boolean; error?: string };

const SECURITY_PATH = "/admin/server/security";

function ctx(userId: string) {
  return { userId, requestId: crypto.randomUUID() };
}

// Stealth mode is the ENABLE_STATUS server.properties flag, so toggling it is a
// live-config change: apply via a recreate and follow the operation. `enable`
// means "turn stealth ON" → ENABLE_STATUS=FALSE (stop answering pings).
export async function setStealthMode(
  _prev: SecurityActionResult | null,
  formData: FormData,
): Promise<SecurityActionResult> {
  const me = await requireAdmin();
  const enable = formData.get("enable") === "true";
  try {
    const res = await rpc.call(
      "lifecycle.recreate",
      {
        reason: `stealth mode ${enable ? "on" : "off"}`,
        envOverrides: { ENABLE_STATUS: enable ? "FALSE" : "TRUE" },
      },
      ctx(me.session.user.id),
    );
    revalidatePath(SECURITY_PATH);
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: actionErrorMessage(err) };
  }
  return { ok: true };
}

// Network hardening writes paper-global.yml in the recreate's stopped window;
// the verb persists the setting and enqueues the recreate.
export async function setNetworkHardening(
  _prev: SecurityActionResult | null,
  formData: FormData,
): Promise<SecurityActionResult> {
  const me = await requireAdmin();
  const enabled = formData.get("enabled") === "true";
  try {
    const res = await rpc.call(
      "security.setNetworkHardening",
      { enabled },
      ctx(me.session.user.id),
    );
    revalidatePath(SECURITY_PATH);
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: actionErrorMessage(err) };
  }
  return { ok: true };
}

export async function banPlayer(
  _prev: SecurityActionResult | null,
  formData: FormData,
): Promise<SecurityActionResult> {
  const me = await requireAdmin();
  const mcUsername = String(formData.get("mcUsername") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  try {
    await rpc.call(
      "security.ban",
      { mcUsername, ...(reason ? { reason } : {}) },
      ctx(me.session.user.id),
    );
    revalidatePath(SECURITY_PATH);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err) };
  }
}

export async function pardonPlayer(
  _prev: SecurityActionResult | null,
  formData: FormData,
): Promise<SecurityActionResult> {
  const me = await requireAdmin();
  const mcUsername = String(formData.get("mcUsername") ?? "").trim();
  try {
    await rpc.call("security.pardon", { mcUsername }, ctx(me.session.user.id));
    revalidatePath(SECURITY_PATH);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err) };
  }
}

export async function banIp(
  _prev: SecurityActionResult | null,
  formData: FormData,
): Promise<SecurityActionResult> {
  const me = await requireAdmin();
  const ip = String(formData.get("ip") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  try {
    await rpc.call(
      "security.banIp",
      { ip, ...(reason ? { reason } : {}) },
      ctx(me.session.user.id),
    );
    revalidatePath(SECURITY_PATH);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err) };
  }
}

export async function pardonIp(
  _prev: SecurityActionResult | null,
  formData: FormData,
): Promise<SecurityActionResult> {
  const me = await requireAdmin();
  const ip = String(formData.get("ip") ?? "").trim();
  try {
    await rpc.call("security.pardonIp", { ip }, ctx(me.session.user.id));
    revalidatePath(SECURITY_PATH);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err) };
  }
}

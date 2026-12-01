"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { requireAdmin } from "../auth-guards";
import { rpc, RpcError } from "../rpc";
import { clampDelay, isRedirectError } from "./_shared";

export type ModsApplyActionResult =
  | { ok: true; operationId: string; alreadyRunning: boolean }
  | { ok: false; error: string };

export async function applyServerMods(
  _prev: ModsApplyActionResult | null,
  formData: FormData,
): Promise<ModsApplyActionResult> {
  const me = await requireAdmin();
  const envValue = String(formData.get("envValue") ?? "").trim().slice(0, 4000);
  const reason =
    String(formData.get("reason") ?? "").trim().slice(0, 200) ||
    "apply server mods";
  const delaySeconds = clampDelay(
    String(formData.get("delaySeconds") ?? "").trim(),
  );
  const warningMessage = String(formData.get("warningMessage") ?? "")
    .trim()
    .slice(0, 200);
  const force = String(formData.get("force") ?? "") === "1";

  try {
    const res = await rpc.call(
      "mods.apply",
      {
        envValue,
        reason,
        ...(delaySeconds > 0 ? { delaySeconds } : {}),
        ...(warningMessage ? { warningMessage } : {}),
        ...(force ? { force } : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/mods");
    revalidatePath("/admin/server/activity");
    revalidatePath("/admin");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    const msg =
      err instanceof RpcError
        ? `${err.code}: ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { ok: false, error: msg };
  }
  return { ok: true, operationId: "", alreadyRunning: false };
}

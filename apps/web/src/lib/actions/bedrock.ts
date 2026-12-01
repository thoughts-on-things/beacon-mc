"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import {
  actionErrorMessage,
  featureToggleInput,
  isRedirectError,
} from "./_shared";

export type BedrockApplyActionResult =
  | { ok: true; changed: boolean; operationId: string | null }
  | { ok: false; error: string };

// Turns Bedrock crossplay on or off. The verb folds the toggle into the active
// loadout through a backup + recreate, so a real change redirects to the
// operation's activity view like the voice toggle does. A no-op (already in
// the requested state) returns `changed: false`.
export async function applyBedrockCrossplay(
  _prev: BedrockApplyActionResult | null,
  formData: FormData,
): Promise<BedrockApplyActionResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "bedrock.apply",
      featureToggleInput(formData),
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/bedrock");
    revalidatePath("/admin/server/loadouts");
    if (!res.operationId) {
      return { ok: true, changed: res.changed, operationId: null };
    }
    revalidatePath("/admin/server/activity");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: actionErrorMessage(err) };
  }
  return { ok: true, changed: true, operationId: null };
}

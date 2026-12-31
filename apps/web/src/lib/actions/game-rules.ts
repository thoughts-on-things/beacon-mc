"use server";

import { revalidatePath } from "next/cache";

import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage } from "./_shared";

export type GameRuleActionResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

export async function setGameRule(id: string, value: string): Promise<GameRuleActionResult> {
  const me = await requireAdmin();
  try {
    const saved = await rpc.call(
      "game.rules.set",
      { id, value },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/game-rules");
    return { ok: true, value: saved.value };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err) };
  }
}

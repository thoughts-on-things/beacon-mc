"use server";

import { revalidatePath } from "next/cache";
import {
  chatAnnouncerConfigSchema,
  type ChatAnnouncerConfig,
} from "@beacon/shared/chat-announcer-service";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage } from "./_shared";

export type ChatAnnouncerActionResult =
  | { ok: true; config: ChatAnnouncerConfig }
  | { ok: false; error: string };

export async function saveChatAnnouncer(
  config: ChatAnnouncerConfig,
): Promise<ChatAnnouncerActionResult> {
  const me = await requireAdmin();
  const parsed = chatAnnouncerConfigSchema.safeParse(config);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid announcer config.",
    };
  }
  try {
    const saved = await rpc.call("chat.announcer.set", parsed.data, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/server/config");
    return { ok: true, config: saved };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

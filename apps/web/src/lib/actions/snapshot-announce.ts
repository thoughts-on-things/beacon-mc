"use server";

import { revalidatePath } from "next/cache";
import {
  backupAnnounceSchema,
  type BackupAnnounce,
} from "@beacon/shared/backup-policy-service";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage } from "./_shared";

export type AnnounceActionResult =
  | { ok: true; announce: BackupAnnounce }
  | { ok: false; error: string };

// Persists the in-game snapshot-announcement config. Called directly with
// the config object: the card auto-saves on every change.
export async function saveAnnounce(
  announce: BackupAnnounce,
): Promise<AnnounceActionResult> {
  const me = await requireAdmin();
  const parsed = backupAnnounceSchema.safeParse(announce);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid announcement config.",
    };
  }
  try {
    const saved = await rpc.call("snapshot.announce.set", parsed.data, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/server/config");
    return { ok: true, announce: saved };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

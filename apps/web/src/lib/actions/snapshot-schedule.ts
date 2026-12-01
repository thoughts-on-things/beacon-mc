"use server";

import { revalidatePath } from "next/cache";
import {
  backupScheduleSchema,
  type BackupSchedule,
} from "@beacon/shared/backup-policy-service";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage } from "./_shared";

// The schedule plus the live clock readouts for both cadences: the local
// snapshot clock (`backup.auto`) and the decoupled offsite copy
// (`backup.offsite`).
export type ScheduleState = {
  schedule: BackupSchedule;
  lastRunAt: number | null;
  lastStatus: string | null;
  nextRunAt: number | null;
  offsiteLastRunAt: number | null;
  offsiteNextRunAt: number | null;
};

export type ScheduleActionResult =
  | { ok: true; state: ScheduleState }
  | { ok: false; error: string };

// Persists the automatic-snapshot schedule. Called directly with the
// schedule object (the card auto-saves on every field change), so there
// is no FormData step. Returns the refreshed clock state.
export async function saveSchedule(
  schedule: BackupSchedule,
): Promise<ScheduleActionResult> {
  const me = await requireAdmin();
  const parsed = backupScheduleSchema.safeParse(schedule);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid schedule.",
    };
  }
  try {
    const state = await rpc.call("snapshot.schedule.set", parsed.data, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/snapshots");
    return { ok: true, state };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

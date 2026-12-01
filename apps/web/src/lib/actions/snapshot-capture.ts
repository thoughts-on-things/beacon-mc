"use server";

import { revalidatePath } from "next/cache";
import type { VerbOutput } from "@beacon/shared/rpc";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage } from "./_shared";

export type CaptureConfig = VerbOutput<"snapshot.capture.get">;

// Persists the world-capture policy — whether snapshots skip regenerable,
// non-save caches (e.g. the Distant Horizons LOD database). Never touches real
// save data: the excludes are filename-anchored and guarded server-side.
export async function saveCapture(input: {
  skipRegenerableCaches: boolean;
}): Promise<{ ok: true; config: CaptureConfig } | { ok: false; error: string }> {
  const me = await requireAdmin();
  try {
    const config = await rpc.call("snapshot.capture.set", input, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/snapshots");
    return { ok: true, config };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

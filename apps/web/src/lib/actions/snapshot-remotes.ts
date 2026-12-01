"use server";

import { revalidatePath } from "next/cache";
import { saveRemoteInputSchema } from "@beacon/shared/backup-remotes-service";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage } from "./_shared";

export type RemoteActionResult = { ok: true } | { ok: false; error: string };

function field(formData: FormData, key: string): string {
  return String(formData.get(key) ?? "").trim();
}

// Creates or updates a snapshot remote. Field names map 1:1 to
// `saveRemoteInputSchema`; the schema is re-checked here so a bad form
// gives a friendly message before the RPC round-trip. An empty secret
// field on an edit means "keep the stored credential".
export async function saveRemote(
  _prev: RemoteActionResult | null,
  formData: FormData,
): Promise<RemoteActionResult> {
  const me = await requireAdmin();
  const id = field(formData, "id");

  const raw = {
    ...(id ? { id } : {}),
    label: field(formData, "label"),
    enabled: formData.get("enabled") != null,
    provider: field(formData, "provider"),
    bucket: field(formData, "bucket"),
    region: field(formData, "region"),
    endpoint: field(formData, "endpoint"),
    prefix: field(formData, "prefix"),
    accessKeyId: field(formData, "accessKeyId"),
    secretAccessKey: field(formData, "secretAccessKey"),
  };

  const parsed = saveRemoteInputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid remote configuration.",
    };
  }

  try {
    await rpc.call("snapshot.remotes.save", parsed.data, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath("/admin/snapshots");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function deleteRemote(id: string): Promise<RemoteActionResult> {
  const me = await requireAdmin();
  try {
    await rpc.call(
      "snapshot.remotes.delete",
      { id },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/snapshots");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

// Verifies a saved remote's credentials. Returns the human-readable
// result for in-place feedback.
export async function testRemote(
  id: string,
): Promise<{ ok: boolean; message: string }> {
  const me = await requireAdmin();
  try {
    return await rpc.call(
      "snapshot.remotes.test",
      { id },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    return { ok: false, message: errorMessage(err) };
  }
}

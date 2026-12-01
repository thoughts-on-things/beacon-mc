"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "../auth-guards";
import { rpc, RpcError } from "../rpc";
import { isRedirectError } from "./_shared";

export type SnapshotActionResult =
  | { ok: true; operationId: string; alreadyRunning: boolean }
  | { ok: false; error: string };

// Enqueues a snapshot through admin-rpc and redirects into the operation
// detail page so the admin lands on the live phase indicator.
export async function startSnapshot(
  _prev: SnapshotActionResult | null,
  formData: FormData,
): Promise<SnapshotActionResult> {
  const me = await requireAdmin();
  const kind = (String(formData.get("kind") ?? "full").trim() || "full") as
    | "full"
    | "config";
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 200);
  const name = String(formData.get("name") ?? "").trim().slice(0, 120) || undefined;
  try {
    const res = await rpc.call(
      "snapshot.create",
      { kind, ...(reason ? { reason } : {}), ...(name ? { name } : {}) },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/snapshots");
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

export type RestoreSnapshotActionResult =
  | { ok: true; operationId: string; alreadyRunning: boolean }
  | { ok: false; error: string };

// Enqueues a snapshot restore ("switch to this snapshot"). Validates
// that at least one scope is requested (world or config): the dialog
// enforces this client-side, but we guard server-side too.
export async function restoreSnapshot(input: {
  snapshotId: string;
  restoreWorld: boolean;
  restoreConfig: boolean;
  safetySnapshot: boolean;
  reconcileLoadout?: boolean;
  delaySeconds?: number;
  warningMessage?: string;
  reason?: string;
}): Promise<RestoreSnapshotActionResult> {
  const me = await requireAdmin();
  if (!input.restoreWorld && !input.restoreConfig) {
    return { ok: false, error: "At least one scope (world or config) must be selected." };
  }
  try {
    const res = await rpc.call(
      "snapshot.restore",
      {
        snapshotId: input.snapshotId,
        restoreWorld: input.restoreWorld,
        restoreConfig: input.restoreConfig,
        safetySnapshot: input.safetySnapshot,
        reconcileLoadout: input.reconcileLoadout ?? true,
        ...(input.delaySeconds ? { delaySeconds: input.delaySeconds } : {}),
        ...(input.warningMessage ? { warningMessage: input.warningMessage } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/snapshots");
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

export type SnapshotMutationResult =
  | { ok: true }
  | { ok: false; error: string };

// Renames (and optionally re-notes) a snapshot. Both fields are optional;
// passing null clears the field, omitting leaves it unchanged.
export async function renameSnapshot(input: {
  id: string;
  name?: string | null;
  note?: string | null;
}): Promise<SnapshotMutationResult> {
  const me = await requireAdmin();
  try {
    await rpc.call(
      "snapshot.rename",
      {
        id: input.id,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/snapshots");
    return { ok: true };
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
}

// Pins or unpins a snapshot. Pinned snapshots are exempt from retention pruning.
export async function pinSnapshot(input: {
  id: string;
  pinned: boolean;
}): Promise<SnapshotMutationResult> {
  const me = await requireAdmin();
  try {
    await rpc.call(
      "snapshot.pin",
      { id: input.id, pinned: input.pinned },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/snapshots");
    return { ok: true };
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
}

// Permanently deletes a snapshot's on-disk files. A pinned snapshot must
// be unpinned first: the server enforces this.
export async function deleteSnapshot(input: {
  id: string;
}): Promise<SnapshotMutationResult> {
  const me = await requireAdmin();
  try {
    await rpc.call(
      "snapshot.delete",
      { id: input.id },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/snapshots");
    return { ok: true };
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
}

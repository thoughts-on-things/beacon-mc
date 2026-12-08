"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "../auth-guards";
import { rpc, RpcError } from "../rpc";
import { clampDelay, isRedirectError } from "./_shared";

export type LifecycleActionResult =
  | { ok: true; operationId: string; alreadyRunning: boolean }
  | { ok: false; error: string };

export type CancelOperationActionResult =
  | {
      ok: true;
      canceled: boolean;
      reason?: "not_found" | "terminal" | "not_cancelable";
      operation: {
        id: string;
        kind: string;
        status: "queued" | "running" | "succeeded" | "failed" | "canceled";
        phase: string | null;
        progress: number | null;
        errorMessage: string | null;
        argsJson: string | null;
        createdAt: number;
        startedAt: number | null;
        endedAt: number | null;
      } | null;
    }
  | { ok: false; error: string };

// Server actions for the lifecycle trio. Each one enqueues the matching
// operation kind through admin-rpc and redirects into the operation
// detail page so the admin lands on the live phase indicator + log pane
// immediately.

export async function startRestart(
  _prev: LifecycleActionResult | null,
  formData: FormData,
): Promise<LifecycleActionResult> {
  return runLifecycleAction("lifecycle.restart", formData);
}

export async function startStop(
  _prev: LifecycleActionResult | null,
  formData: FormData,
): Promise<LifecycleActionResult> {
  return runLifecycleAction("lifecycle.stop", formData);
}

export async function startStart(
  _prev: LifecycleActionResult | null,
  formData: FormData,
): Promise<LifecycleActionResult> {
  return runLifecycleAction("lifecycle.start", formData);
}

export async function cancelScheduledOperation(
  _prev: CancelOperationActionResult | null,
  formData: FormData,
): Promise<CancelOperationActionResult> {
  const me = await requireAdmin();
  const id = String(formData.get("operationId") ?? "").trim();
  if (!id) return { ok: false, error: "operation id is required" };

  try {
    const res = await rpc.call(
      "operations.cancel",
      {
        id,
        reason: "canceled by admin before the disruptive phase",
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/activity");
    revalidatePath(`/admin/server/activity/${id}`);
    revalidatePath("/admin");
    return {
      ok: true,
      canceled: res.canceled,
      reason: res.reason,
      operation: res.operation
        ? {
            id: res.operation.id,
            kind: res.operation.kind,
            status: res.operation.status,
            phase: res.operation.phase,
            progress: res.operation.progress,
            errorMessage: res.operation.errorMessage,
            argsJson: res.operation.argsJson,
            createdAt: res.operation.createdAt,
            startedAt: res.operation.startedAt,
            endedAt: res.operation.endedAt,
          }
        : null,
    };
  } catch (err) {
    const msg =
      err instanceof RpcError
        ? `${err.code}: ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { ok: false, error: msg };
  }
}

// Recreate takes the lifecycle action shape plus an envOverrides JSON
// payload. Only allowlisted keys (see managed-env-service) make it
// through to admin-rpc; anything else is rejected at the verb boundary.
// The form expects `envOverridesJson` to be a single hidden input value —
// the caller serialises before submit.
export async function startRecreate(
  _prev: LifecycleActionResult | null,
  formData: FormData,
): Promise<LifecycleActionResult> {
  const me = await requireAdmin();
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 200);
  const delaySeconds = clampDelay(
    String(formData.get("delaySeconds") ?? "").trim(),
  );
  const warningMessage = String(formData.get("warningMessage") ?? "")
    .trim()
    .slice(0, 200);
  const allowUnsafeVersionDowngrade =
    formData.get("allowUnsafeVersionDowngrade") === "true" ||
    formData.get("allowUnsafeVersionDowngrade") === "on" ||
    formData.get("allowUnsafeVersionDowngrade") === "1";
  const rawOverrides = String(formData.get("envOverridesJson") ?? "{}");
  const envOverrides: Record<string, string> = {};
  try {
    const parsed = JSON.parse(rawOverrides) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") envOverrides[k] = v;
      }
    }
  } catch {
    return { ok: false, error: "invalid envOverrides payload" };
  }

  try {
    const res = await rpc.call(
      "lifecycle.recreate",
      {
        ...(reason ? { reason } : {}),
        envOverrides,
        ...(delaySeconds > 0 ? { delaySeconds } : {}),
        ...(warningMessage ? { warningMessage } : {}),
        ...(allowUnsafeVersionDowngrade
          ? { allowUnsafeVersionDowngrade }
          : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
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

async function runLifecycleAction(
  verb: "lifecycle.restart" | "lifecycle.stop" | "lifecycle.start",
  formData: FormData,
): Promise<LifecycleActionResult> {
  const me = await requireAdmin();
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 200);
  const delayRaw = String(formData.get("delaySeconds") ?? "").trim();
  const delaySeconds = clampDelay(delayRaw);
  const warningMessage = String(formData.get("warningMessage") ?? "")
    .trim()
    .slice(0, 200);
  try {
    const payload: Record<string, unknown> = {};
    if (reason) payload.reason = reason;
    // `lifecycle.start` has no warning surface: the server is offline before
    // it runs. Send only `reason` for that verb.
    if (verb !== "lifecycle.start") {
      if (delaySeconds > 0) payload.delaySeconds = delaySeconds;
      if (warningMessage) payload.warningMessage = warningMessage;
    }
    const res = await rpc.call(
      verb,
      payload as never,
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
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

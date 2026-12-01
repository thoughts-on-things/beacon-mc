"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "../auth-guards";
import { rpc, RpcError } from "../rpc";
import { clampDelay, isRedirectError } from "./_shared";
import type { WorldLevelType } from "@beacon/shared/worlds-service";

export type WorldsActionResult = { ok: true } | { ok: false; error: string };

export type WorldsActivateResult =
  | { ok: true; operationId: string; alreadyRunning: boolean }
  | { ok: false; error: string };

function readMessage(err: unknown): string {
  return err instanceof RpcError
    ? `${err.code}: ${err.message}`
    : err instanceof Error
      ? err.message
      : String(err);
}

export async function createWorld(input: {
  name: string;
  seed?: string;
  levelType: WorldLevelType;
  hardcore?: boolean;
  generateStructures?: boolean;
  generatorSettings?: string;
  description?: string | null;
  fields?: { label: string; value: string }[];
}): Promise<WorldsActionResult> {
  const me = await requireAdmin();
  const seed = input.seed?.trim() ?? "";
  const generatorSettings = input.generatorSettings?.trim() ?? "";
  const description = input.description?.trim() ? input.description.trim() : null;
  const fields = (input.fields ?? [])
    .map((f) => ({ label: f.label.trim(), value: f.value.trim() }))
    .filter((f) => f.label.length > 0 && f.value.length > 0);
  try {
    await rpc.call(
      "worlds.create",
      {
        name: input.name.trim(),
        ...(seed ? { seed } : {}),
        levelType: input.levelType,
        hardcore: input.hardcore ?? false,
        generateStructures: input.generateStructures ?? true,
        ...(generatorSettings ? { generatorSettings } : {}),
        ...(description !== null ? { description } : {}),
        ...(fields.length > 0 ? { fields } : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/worlds");
    revalidatePath("/");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

async function activateWorld(input: {
  name: string;
  delaySeconds?: number;
  warningMessage?: string;
}): Promise<WorldsActivateResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "worlds.activate",
      {
        name: input.name.trim(),
        ...(input.delaySeconds ? { delaySeconds: input.delaySeconds } : {}),
        ...(input.warningMessage ? { warningMessage: input.warningMessage } : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/worlds");
    revalidatePath("/admin/server");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: readMessage(err) };
  }
  return { ok: true, operationId: "", alreadyRunning: false };
}

export async function activateWorldFromForm(
  _prev: WorldsActivateResult | null,
  formData: FormData,
): Promise<WorldsActivateResult> {
  return activateWorld({
    name: String(formData.get("name") ?? ""),
    delaySeconds: clampDelay(String(formData.get("delaySeconds") ?? "")),
    warningMessage:
      String(formData.get("warningMessage") ?? "").trim().slice(0, 200) ||
      undefined,
  });
}

export async function renameWorld(
  _prev: WorldsActionResult | null,
  formData: FormData,
): Promise<WorldsActionResult> {
  const me = await requireAdmin();
  const from = String(formData.get("from") ?? "").trim();
  const to = String(formData.get("to") ?? "").trim();
  try {
    await rpc.call(
      "worlds.rename",
      { from, to },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/worlds");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

export type WorldMetadataView = {
  description: string | null;
  fields: { label: string; value: string }[];
};

export type SetWorldMetadataResult =
  | { ok: true; metadata: WorldMetadataView }
  | { ok: false; error: string };

export async function setWorldMetadata(
  input: {
    name: string;
    description: string | null;
    fields: { label: string; value: string }[];
  },
): Promise<SetWorldMetadataResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "worlds.metadata.set",
      {
        name: input.name.trim(),
        description: input.description,
        fields: input.fields,
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/worlds");
    revalidatePath("/");
    return { ok: true, metadata: res.metadata };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

export async function deleteWorld(
  _prev: WorldsActionResult | null,
  formData: FormData,
): Promise<WorldsActionResult> {
  const me = await requireAdmin();
  const name = String(formData.get("name") ?? "").trim();
  try {
    await rpc.call(
      "worlds.delete",
      { name },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/worlds");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

"use server";

import {
  customModSpecSchema,
  saveCustomModCredentialInputSchema,
  type CustomModSource,
  type RedactedCustomModCredential,
} from "@beacon/shared/custom-mods";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage } from "./_shared";

// Server actions for the custom mod library (see @beacon/shared/custom-mods).
// Every mutation is an admin-rpc verb; tokens pass through once on save and
// are never returned.

export type CustomModLibrary = {
  sources: CustomModSource[];
  credentials: RedactedCustomModCredential[];
};

export type CustomModActionResult<T = undefined> =
  | ({ ok: true } & (T extends undefined ? object : { value: T }))
  | { ok: false; error: string };

async function call<V extends Parameters<typeof rpc.call>[0]>(
  verb: V,
  args: Parameters<typeof rpc.call<V>>[1],
) {
  const me = await requireAdmin();
  return rpc.call(verb, args, {
    userId: me.session.user.id,
    requestId: crypto.randomUUID(),
  });
}

export async function listCustomMods(): Promise<CustomModActionResult<CustomModLibrary>> {
  try {
    return { ok: true, value: await call("customMods.list", {}) };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function addCustomMod(input: {
  name?: string;
  spec: unknown;
  credentialId?: string | null;
}): Promise<CustomModActionResult<CustomModSource>> {
  const spec = customModSpecSchema.safeParse(input.spec);
  if (!spec.success) {
    return { ok: false, error: spec.error.issues[0]?.message ?? "Invalid source." };
  }
  try {
    const { source } = await call("customMods.add", {
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      spec: spec.data,
      credentialId: input.credentialId ?? null,
    });
    return { ok: true, value: source };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function refreshCustomMod(
  id: string,
): Promise<CustomModActionResult<{ source: CustomModSource; newVersionId: string | null }>> {
  try {
    return { ok: true, value: await call("customMods.refresh", { id }) };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function removeCustomMod(id: string): Promise<CustomModActionResult> {
  try {
    await call("customMods.remove", { id });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function saveCustomModCredential(
  input: unknown,
): Promise<CustomModActionResult<RedactedCustomModCredential>> {
  const parsed = saveCustomModCredentialInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid credential." };
  }
  try {
    const { credential } = await call("customMods.saveCredential", parsed.data);
    return { ok: true, value: credential };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function deleteCustomModCredential(id: string): Promise<CustomModActionResult> {
  try {
    await call("customMods.deleteCredential", { id });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

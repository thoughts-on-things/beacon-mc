"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import type { ClientModEntry } from "@beacon/shared/client-pack";
import type { LoadoutModConfig } from "@beacon/shared/mod-config";
import type { VerbOutput } from "@beacon/shared/rpc";
import { captureCurrentAsLoadoutInput } from "@beacon/shared/loadouts";
import { isAllowedEnvKey } from "@beacon/shared/server-env-spec";

import { requireAdmin } from "../auth-guards";
import { rpc, RpcError } from "../rpc";
import { actionErrorMessage, clampDelay, isRedirectError } from "./_shared";

export type LoadoutActionResult =
  | { ok: true; warnings?: string[] }
  | { ok: false; error: string };

export type DeriveClientPackResult =
  | { ok: true; data: VerbOutput<"loadout.deriveClientPack"> }
  | { ok: false; error: string };

export type LoadoutActivateResult =
  | { ok: true; operationId: string; alreadyRunning: boolean }
  | { ok: false; error: string };

export type CreateBlankLoadoutResult =
  | { ok: true; id: string }
  | { ok: false; error: string };

function readMessage(err: unknown): string {
  return err instanceof RpcError
    ? `${err.code}: ${err.message}`
    : actionErrorMessage(err);
}

export async function saveLoadout(input: {
  id?: string;
  name: string;
  description: string | null;
  worldName: string;
  env: Record<string, string>;
  modsEnv: string;
  // Per-mod config, like the client-pack fields below: optional, and omitting
  // it leaves the saved config untouched (the verb layer carries it forward),
  // so a rename/env/world save never wipes it.
  modConfig?: LoadoutModConfig;
  // Client-pack fields are optional: only the editor's client-mods section
  // sends them. Omitting a field leaves the saved pack untouched (the verb
  // layer carries it forward), so a rename/env/world save never wipes it.
  clientMods?: ClientModEntry[];
  clientLoader?: "" | "fabric" | "quilt" | "neoforge" | "forge";
  clientLoaderVersion?: string;
  shared?: boolean;
  clientPackName?: string | null;
  clientPackSummary?: string | null;
}): Promise<LoadoutActionResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "loadouts.save",
      {
        ...(input.id ? { id: input.id } : {}),
        name: input.name.trim(),
        description: input.description?.trim() ? input.description.trim() : null,
        worldName: input.worldName.trim(),
        env: input.env,
        modsEnv: input.modsEnv,
        ...(input.modConfig !== undefined
          ? { modConfig: input.modConfig }
          : {}),
        ...(input.clientMods !== undefined
          ? { clientMods: input.clientMods }
          : {}),
        ...(input.clientLoader !== undefined
          ? { clientLoader: input.clientLoader }
          : {}),
        ...(input.clientLoaderVersion !== undefined
          ? { clientLoaderVersion: input.clientLoaderVersion }
          : {}),
        ...(input.shared !== undefined ? { shared: input.shared } : {}),
        ...(input.clientPackName !== undefined
          ? { clientPackName: input.clientPackName }
          : {}),
        ...(input.clientPackSummary !== undefined
          ? { clientPackSummary: input.clientPackSummary }
          : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/loadouts");
    revalidatePath("/admin/server/mods");
    revalidatePath("/admin/server/worlds");
    // Player surfaces render the active loadout's pack.
    revalidatePath("/install-guide");
    revalidatePath("/downloads");
    return res.warnings.length > 0
      ? { ok: true, warnings: res.warnings }
      : { ok: true };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

// Resolves a loadout's server mods against Modrinth and proposes the
// client-side ones for review. Read-only; the editor merges the proposal
// with the operator's saved choices before saving.
export async function deriveClientPack(
  loadoutId: string,
): Promise<DeriveClientPackResult> {
  const me = await requireAdmin();
  try {
    const data = await rpc.call(
      "loadout.deriveClientPack",
      { loadoutId },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

export async function updateLoadoutFromCurrent(
  _prev: LoadoutActionResult | null,
  formData: FormData,
): Promise<LoadoutActionResult> {
  const me = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return { ok: false, error: "id is required" };
  try {
    // Read live state via loadouts.list (cheap; the page just used it).
    const listed = await rpc.call(
      "loadouts.list",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    const existing = listed.loadouts.find((l) => l.id === id);
    if (!existing) return { ok: false, error: "loadout not found" };
    // "Import live changes" ADOPTS what the server is actually running — the
    // whole point is to reconcile the loadout to an out-of-band change (a
    // snapshot restore, an external `docker compose up`) so a later Apply
    // doesn't revert it. So snapshot the LIVE container env, not the
    // last-applied cache: the cache still holds the pre-divergence values, and
    // saving those would re-stage the very state the operator wants to drop.
    //
    // Filter the live env to Beacon's managed namespace — the settings
    // allowlist plus any raw keys a previous apply tracked (the cache) — so
    // image/OS env (PATH, JAVA_HOME, itzg internals) never leaks into the
    // loadout. captureCurrentAsLoadoutInput then drops the keys a loadout can't
    // hold (enforced invariants, protected EULA/RCON, world-owned LEVEL/SEED,
    // MODRINTH_PROJECTS), so the env round-trips through loadouts.save cleanly.
    // The cache is the fallback only when the container can't be inspected —
    // there's no live state to read, so re-saving the applied state is the best
    // we can do (and never wipes the loadout to empty).
    const cacheKeys = new Set(Object.keys(listed.current.managedEnv));
    const liveManaged: Record<string, string> = {};
    for (const [k, v] of Object.entries(listed.current.liveEnv)) {
      if (isAllowedEnvKey(k) || cacheKeys.has(k)) liveManaged[k] = v;
    }
    const fromLive = listed.current.containerAvailable;
    const captured = captureCurrentAsLoadoutInput(
      {
        name: existing.name,
        description: existing.description,
        managedEnv: fromLive ? liveManaged : listed.current.managedEnv,
        modsEnv: fromLive
          ? (listed.current.liveEnv.MODRINTH_PROJECTS ?? "")
          : listed.current.modsEnv,
        // Empty LEVEL falls back to the itzg default ("world") inside the
        // capture helper — matching what the container is really running.
        worldName: fromLive
          ? (listed.current.liveEnv.LEVEL ?? "")
          : listed.current.worldName,
      },
      null,
    );
    await rpc.call(
      "loadouts.save",
      {
        id,
        name: existing.name,
        description: existing.description,
        worldName: captured.worldName,
        env: captured.env,
        modsEnv: captured.modsEnv,
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/loadouts");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

// Creates a blank loadout with just a name (and optional description).
// The editor at /admin/server/loadouts/[id] takes it from there: pick a
// world, stage mods, set env. The live container is untouched until the
// operator activates it. Terraform-style "declare first, apply later".
export async function createBlankLoadout(
  _prev: CreateBlankLoadoutResult | null,
  formData: FormData,
): Promise<CreateBlankLoadoutResult> {
  const me = await requireAdmin();
  const name = String(formData.get("name") ?? "").trim();
  const descriptionRaw = String(formData.get("description") ?? "").trim();
  if (!name) return { ok: false, error: "Name is required" };
  try {
    const res = await rpc.call(
      "loadouts.save",
      {
        name,
        description: descriptionRaw || null,
        // `world` is the itzg LEVEL default; the editor lets the
        // operator pick something else.
        worldName: "world",
        env: {},
        modsEnv: "",
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/loadouts");
    return { ok: true, id: res.loadout.id };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

export async function saveCurrentAsLoadout(
  _prev: LoadoutActionResult | null,
  formData: FormData,
): Promise<LoadoutActionResult> {
  const me = await requireAdmin();
  const name = String(formData.get("name") ?? "").trim();
  const descriptionRaw = String(formData.get("description") ?? "").trim();
  if (!name) return { ok: false, error: "Name is required" };
  try {
    await rpc.call(
      "loadouts.saveCurrent",
      { name, description: descriptionRaw || null },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/loadouts");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

export async function copyLoadout(
  _prev: LoadoutActionResult | null,
  formData: FormData,
): Promise<LoadoutActionResult> {
  const me = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  const newName = String(formData.get("newName") ?? "").trim();
  if (!id || !newName) {
    return { ok: false, error: "id and newName are required" };
  }
  try {
    await rpc.call(
      "loadouts.copy",
      { id, newName },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/loadouts");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

export async function deleteLoadout(
  _prev: LoadoutActionResult | null,
  formData: FormData,
): Promise<LoadoutActionResult> {
  const me = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  try {
    await rpc.call(
      "loadouts.delete",
      { id },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/loadouts");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: readMessage(err) };
  }
}

// Reconcile the live server to the active loadout (the terraform "apply").
// Drift appears when the active loadout is edited in the editor without
// applying; this pushes it live. The backend derives the desired env from the
// active loadout, so an empty envOverrides patch is a pure reconcile — if
// nothing differs, the no-op gate skips the recreate.
export async function applyActiveLoadout(
  _prev: LoadoutActivateResult | null,
  formData: FormData,
): Promise<LoadoutActivateResult> {
  const me = await requireAdmin();
  try {
    const delaySeconds = clampDelay(String(formData.get("delaySeconds") ?? ""));
    const warningMessage =
      String(formData.get("warningMessage") ?? "").trim().slice(0, 200) ||
      undefined;
    const res = await rpc.call(
      "lifecycle.recreate",
      {
        reason: "apply active loadout",
        envOverrides: {},
        ...(delaySeconds > 0 ? { delaySeconds } : {}),
        ...(warningMessage ? { warningMessage } : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/loadouts");
    revalidatePath("/admin/server/activity");
    revalidatePath("/admin/server");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: readMessage(err) };
  }
  return { ok: true, operationId: "", alreadyRunning: false };
}

export async function activateLoadout(
  _prev: LoadoutActivateResult | null,
  formData: FormData,
): Promise<LoadoutActivateResult> {
  const me = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return { ok: false, error: "id is required" };
  try {
    const res = await rpc.call(
      "loadouts.activate",
      {
        id,
        delaySeconds: clampDelay(String(formData.get("delaySeconds") ?? "")),
        warningMessage:
          String(formData.get("warningMessage") ?? "").trim().slice(0, 200) ||
          undefined,
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/loadouts");
    revalidatePath("/admin/server");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: readMessage(err) };
  }
  return { ok: true, operationId: "", alreadyRunning: false };
}

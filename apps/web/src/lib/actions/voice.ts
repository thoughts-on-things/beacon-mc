"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import type { VerbOutput } from "@beacon/shared/rpc";
import { DEFAULT_VOICE_CHAT_SETTINGS } from "@beacon/shared/voice-chat";

import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import {
  actionErrorMessage,
  clampDelay,
  featureToggleInput,
  isRedirectError,
} from "./_shared";

export type VoiceApplyActionResult =
  | { ok: true; changed: boolean; operationId: string | null }
  | { ok: false; error: string };

export type VoiceDiagnoseActionResult =
  | { ok: true; report: VerbOutput<"voice.diagnose"> }
  | { ok: false; error: string };

export type VoiceConfigureActionResult =
  | {
      ok: true;
      changed: boolean;
      operationId: string | null;
      alreadyRunning?: boolean;
    }
  | { ok: false; error: string };

// Runs the read-only server-side voice health check. No state change, so unlike
// the apply it just returns the report for the card to render in place.
export async function runVoiceDiagnostics(): Promise<VoiceDiagnoseActionResult> {
  const me = await requireAdmin();
  try {
    const report = await rpc.call(
      "voice.diagnose",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    return { ok: true, report };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err) };
  }
}

// Enables/disables proximity voice chat. Edits the active loadout's desired
// state (server mod + client pack) and applies it through a backup + recreate,
// so this redirects to the operation's activity view like the mods apply does.
// A no-op (already in the requested state) returns `changed: false`.
export async function applyVoiceChat(
  _prev: VoiceApplyActionResult | null,
  formData: FormData,
): Promise<VoiceApplyActionResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call(
      "voice.apply",
      featureToggleInput(formData),
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/voice");
    revalidatePath("/admin/server/loadouts");
    revalidatePath("/admin/server/mods");
    // Player surfaces render the active loadout's pack.
    revalidatePath("/install-guide");
    revalidatePath("/downloads");
    if (!res.operationId) {
      return { ok: true, changed: res.changed, operationId: null };
    }
    revalidatePath("/admin/server/activity");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: actionErrorMessage(err) };
  }
  return { ok: true, changed: true, operationId: null };
}

export async function configureVoiceChat(
  _prev: VoiceConfigureActionResult | null,
  formData: FormData,
): Promise<VoiceConfigureActionResult> {
  const me = await requireAdmin();
  const delaySeconds = clampDelay(
    String(formData.get("delaySeconds") ?? "").trim(),
  );
  const warningMessage = String(formData.get("warningMessage") ?? "")
    .trim()
    .slice(0, 200);

  try {
    const res = await rpc.call(
      "voice.configure",
      {
        settings: {
          maxVoiceDistance: readNumber(
            formData,
            "maxVoiceDistance",
            DEFAULT_VOICE_CHAT_SETTINGS.maxVoiceDistance,
          ),
          whisperDistance: readNumber(
            formData,
            "whisperDistance",
            DEFAULT_VOICE_CHAT_SETTINGS.whisperDistance,
          ),
          broadcastRange: readNumber(
            formData,
            "broadcastRange",
            DEFAULT_VOICE_CHAT_SETTINGS.broadcastRange,
          ),
          enableGroups: readBoolean(formData, "enableGroups"),
          allowRecording: readBoolean(formData, "allowRecording"),
          spectatorInteraction: readBoolean(formData, "spectatorInteraction"),
          spectatorPlayerPossession: readBoolean(
            formData,
            "spectatorPlayerPossession",
          ),
          forceVoiceChat: readBoolean(formData, "forceVoiceChat"),
          loginTimeoutMs: readNumber(
            formData,
            "loginTimeoutMs",
            DEFAULT_VOICE_CHAT_SETTINGS.loginTimeoutMs,
          ),
          allowPings: readBoolean(formData, "allowPings"),
        },
        ...(delaySeconds > 0 ? { delaySeconds } : {}),
        ...(warningMessage ? { warningMessage } : {}),
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/voice");
    revalidatePath("/admin/server/loadouts");
    if (!res.operationId) {
      return {
        ok: true,
        changed: res.changed,
        operationId: null,
        alreadyRunning: res.alreadyRunning,
      };
    }
    revalidatePath("/admin/server/activity");
    redirect(`/admin/server/activity/${res.operationId}`);
  } catch (err) {
    if (isRedirectError(err)) throw err;
    return { ok: false, error: actionErrorMessage(err) };
  }
  return { ok: true, changed: true, operationId: null };
}

function readBoolean(formData: FormData, name: string): boolean {
  return String(formData.get(name) ?? "") === "true";
}

function readNumber(
  formData: FormData,
  name: string,
  fallback: number,
): number {
  const parsed = Number(String(formData.get(name) ?? "").trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

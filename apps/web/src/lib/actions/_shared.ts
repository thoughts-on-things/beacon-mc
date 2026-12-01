import "server-only";
import { RpcError } from "../rpc";

// Clamp a form-supplied delay to the 0–1800s window the verb inputs cap
// at via zod; non-numeric or non-positive input means "no delay".
export function clampDelay(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(1800, Math.floor(n));
}

// `redirect()` throws a sentinel error; an action that calls it must
// rethrow that rather than swallow it as a failure.
export function isRedirectError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const digest = (err as { digest?: unknown }).digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

/**
 * String form of an unknown thrown value, formatted for an action's UI
 * error field. `RpcError` carries a typed code worth surfacing.
 */
export function actionErrorMessage(err: unknown): string {
  if (err instanceof RpcError) return `${err.code}: ${err.message}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * The verb input of a feature on/off toggle (voice chat, Bedrock crossplay)
 * from its apply form: the target state plus the optional restart countdown
 * and in-game warning.
 */
export function featureToggleInput(formData: FormData): {
  enabled: boolean;
  delaySeconds?: number;
  warningMessage?: string;
} {
  const delaySeconds = clampDelay(
    String(formData.get("delaySeconds") ?? "").trim(),
  );
  const warningMessage = String(formData.get("warningMessage") ?? "")
    .trim()
    .slice(0, 200);
  return {
    enabled: String(formData.get("enabled") ?? "") === "true",
    ...(delaySeconds > 0 ? { delaySeconds } : {}),
    ...(warningMessage ? { warningMessage } : {}),
  };
}

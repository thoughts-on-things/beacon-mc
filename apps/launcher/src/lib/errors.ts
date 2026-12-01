/**
 * A user-facing message from a caught error. Tauri commands (`invoke`) and
 * plugin calls reject with the Rust side's plain `String`, not an `Error`, and
 * those strings are the actionable part ("No Java 25 found…", "sha1 mismatch
 * for mods/x.jar"), so they must not collapse into the generic fallback.
 */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

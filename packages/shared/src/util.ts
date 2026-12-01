// Tiny cross-package helpers. Keep this file dependency-free so any
// workspace can import it without dragging the rest of @beacon/shared.

/** Read a required env var, throwing a clear message when it's missing. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Human-readable byte size: `0 B`, `512 B`, `1.5 MB`, `12 GB`. One source for
 * every surface (snapshot logs, the dashboard) so they format identically.
 */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

/** Best-effort string for an unknown thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Extract the origin (`scheme://host[:port]`) from an absolute URL, or `null`
 * when the value is empty or unparseable. Used wherever the app links out to
 * the operator's configured Atlas: a draft listing has no URL yet, and a
 * paste-garbage URL should produce no link rather than crash. The input is
 * trusted to have already been canonicalised by `normalizeAtlasListing`.
 */
export function parseOrigin(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  try {
    return new URL(v).origin;
  } catch {
    return null;
  }
}

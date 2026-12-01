/**
 * Shared formatting helpers. Kept tiny + pure so they unit-test without a DOM
 * and stay consistent across the install/download/launch surfaces.
 */

/** Bytes to a compact human size (MB, or GB past 1024 MB). `<= 0` → "0 MB". */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

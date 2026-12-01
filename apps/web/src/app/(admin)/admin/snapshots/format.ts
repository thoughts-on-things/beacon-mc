// Shared formatting for the snapshots surface. Pure (no "use client") so both
// the server-rendered overview strip and the client rows/dialogs can import it.

// Byte formatting is the one shared with admin-rpc's snapshot logs, so the
// dashboard and the operation stream report sizes identically.
export { formatBytes } from "@beacon/shared/util";

// Relative time from an epoch-ms timestamp ("just now", "2h ago", "May 17").
// Mirrors lib/activity-format's string-based formatter but takes ms so callers
// don't round-trip through ISO.
export function formatRelative(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return "just now";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

// Absolute UTC stamp for tooltips / precise readouts: "2026-05-17 13:24 UTC".
export function formatUtc(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// The UTC calendar day an epoch-ms falls on, as `YYYY-MM-DD`. Used to group the
// snapshot library by day; stable across the server/client boundary (UTC).
export function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// A friendly heading for a day group: "Today" / "Yesterday" / "May 17, 2026"
// (all UTC, to match the day buckets and the schedule's UTC slots).
export function formatDayHeading(ms: number): string {
  const today = utcDayKey(Date.now());
  const key = utcDayKey(ms);
  if (key === today) return "Today";
  const yesterday = utcDayKey(Date.now() - 24 * 60 * 60 * 1000);
  if (key === yesterday) return "Yesterday";
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

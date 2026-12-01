import "server-only";
import {
  listActivityEvents,
  type ActivityCursor,
  type ActivityEvent,
  type ActivityPage,
} from "@beacon/shared/activity-service";
import type { ActivityKind } from "@beacon/shared/db";
import { db } from "@/db/client";

export type { ActivityEvent, ActivityCursor, ActivityKind, ActivityPage };

const HOME_FEED_LIMIT = 12;
const MAX_FEED_LIMIT = 50;
const STREAM_PAGE_LIMIT = 25;

/**
 * Recent server-wide activity for the home "Live feed": joins, leaves,
 * deaths, advancements, and broadcasts, newest first. The home page seeds
 * the live feed on the server render; the shared home poller refreshes it
 * via `/api/live`.
 */
export function getRecentActivity(limit: number = HOME_FEED_LIMIT): ActivityEvent[] {
  const capped = Math.min(Math.max(Math.trunc(limit) || HOME_FEED_LIMIT, 1), MAX_FEED_LIMIT);
  return listActivityEvents(db, { limit: capped, excludeRecipes: true }).events;
}

/**
 * A page of server-wide activity for the `/today` activity stream — the
 * same event source as the home Live feed, but filterable by kind and
 * paginated with a keyset cursor for "load older". Newest first.
 */
export function getActivityPage(opts: {
  kinds?: readonly ActivityKind[];
  before?: ActivityCursor | null;
  limit?: number;
}): ActivityPage {
  const limit = Math.min(
    Math.max(Math.trunc(opts.limit ?? STREAM_PAGE_LIMIT) || STREAM_PAGE_LIMIT, 1),
    MAX_FEED_LIMIT,
  );
  const kinds = opts.kinds && opts.kinds.length > 0 ? opts.kinds : undefined;
  return listActivityEvents(db, {
    limit,
    kinds,
    before: opts.before ?? null,
    excludeRecipes: true,
  });
}

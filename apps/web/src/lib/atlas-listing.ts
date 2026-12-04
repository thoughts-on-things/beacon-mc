import "server-only";

import { eq } from "drizzle-orm";
import { scheduledJobs, settings as appSettings } from "@beacon/shared/db";
import {
  ATLAS_LISTING_KEY,
  DEFAULT_ATLAS_LISTING,
  normalizeAtlasListing,
  type AtlasListingSettings,
} from "@thoughts-on-things/beacon-protocol/publish";
import { db } from "@/db/client";

// The beacon side of the Atlas listing. Atlas owns every operator-typed field
// and the credentials live in env, so this local row is three facts: the
// publisher's on/off gate (`enabled`), the slug Atlas minted (cached for the
// `/b/<slug>` deep-link), and the explicit public Vantage opt-in (`publishMap`).
// Everything else is read live via `atlas-management.ts`.

/** The stored Atlas-listing settings, or the all-default record. */
export function getAtlasListing(): AtlasListingSettings {
  const row = db
    .select({ valueJson: appSettings.valueJson })
    .from(appSettings)
    .where(eq(appSettings.key, ATLAS_LISTING_KEY))
    .limit(1)
    .all()[0];
  if (!row) return DEFAULT_ATLAS_LISTING;
  try {
    return normalizeAtlasListing(JSON.parse(row.valueJson));
  } catch {
    return DEFAULT_ATLAS_LISTING;
  }
}

/** Persist the Atlas-listing settings, normalising before write. */
export function upsertAtlasListing(value: AtlasListingSettings): void {
  const valueJson = JSON.stringify(normalizeAtlasListing(value));
  const updatedAt = new Date();
  db.insert(appSettings)
    .values({ key: ATLAS_LISTING_KEY, valueJson, updatedAt })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { valueJson, updatedAt },
    })
    .run();
}

/**
 * Cache the slug Atlas minted (learned from the live `ManagementView`) so the
 * `/b/<slug>` deep-link survives an Atlas outage.
 */
export function setAtlasSlug(slug: string): void {
  upsertAtlasListing({ ...getAtlasListing(), slug });
}

/** The last recorded run of the `admin-rpc` heartbeat publisher, if any. */
export function getPublisherStatus(): {
  lastRunAt: Date | null;
  lastStatus: string | null;
} | null {
  const row = db
    .select({
      lastRunAt: scheduledJobs.lastRunAt,
      lastStatus: scheduledJobs.lastStatus,
    })
    .from(scheduledJobs)
    .where(eq(scheduledJobs.id, "beacon_heartbeat"))
    .limit(1)
    .all()[0];
  return row ?? null;
}

import { eq } from "drizzle-orm";
import { scheduledJobs, settings } from "@beacon/shared/db";
import {
  ATLAS_LISTING_KEY,
  DEFAULT_ATLAS_LISTING,
  normalizeAtlasListing,
  type AtlasListingSettings,
} from "@thoughts-on-things/beacon-protocol/publish";
import {
  BEACON_PUBLISH_JOB,
  resolveAtlasCredentials,
} from "../lib/beacon-publisher.js";
import { defineVerb } from "./registry.js";
import type { DB } from "../db/client.js";

type ListingPatch = Partial<AtlasListingSettings>;

function readListing(db: DB): AtlasListingSettings {
  const row = db
    .select({ valueJson: settings.valueJson })
    .from(settings)
    .where(eq(settings.key, ATLAS_LISTING_KEY))
    .limit(1)
    .all()[0];
  if (!row) return DEFAULT_ATLAS_LISTING;
  try {
    return normalizeAtlasListing(JSON.parse(row.valueJson));
  } catch {
    return DEFAULT_ATLAS_LISTING;
  }
}

function writeListing(db: DB, listing: AtlasListingSettings): void {
  const valueJson = JSON.stringify(normalizeAtlasListing(listing));
  const updatedAt = new Date();
  db.insert(settings)
    .values({ key: ATLAS_LISTING_KEY, valueJson, updatedAt })
    .onConflictDoUpdate({
      target: settings.key,
      set: { valueJson, updatedAt },
    })
    .run();
}

function readPublisher(db: DB): { lastRunAt: number | null; lastStatus: string | null } {
  const row = db
    .select({
      lastRunAt: scheduledJobs.lastRunAt,
      lastStatus: scheduledJobs.lastStatus,
    })
    .from(scheduledJobs)
    .where(eq(scheduledJobs.id, BEACON_PUBLISH_JOB))
    .limit(1)
    .all()[0];
  return {
    lastRunAt: row?.lastRunAt ? row.lastRunAt.getTime() : null,
    lastStatus: row?.lastStatus ?? null,
  };
}

function view(listing: AtlasListingSettings) {
  // "publishable" mirrors the publisher's runtime gate exactly: the operator
  // opt-in (local settings) AND the Atlas registration credentials present in
  // env. Sharing `resolveAtlasCredentials` keeps the dashboard's reported
  // readiness from drifting from what the publisher will actually do.
  const hasCredentials = resolveAtlasCredentials() != null;
  return {
    enabled: listing.enabled,
    slug: listing.slug,
    publishMap: listing.publishMap,
    hasCredentials,
    publishable: listing.enabled && hasCredentials,
  };
}

function response(db: DB) {
  const listing = readListing(db);
  return {
    listing: view(listing),
    publisher: readPublisher(db),
  };
}

function applyPatch(existing: AtlasListingSettings, patch: ListingPatch): AtlasListingSettings {
  return normalizeAtlasListing({
    ...existing,
    ...defined(patch),
  });
}

function defined<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

export const listingGet = defineVerb("atlas.listing.get", async (_args, ctx) =>
  response(ctx.db),
);

export const listingSet = defineVerb("atlas.listing.set", async (args, ctx) => {
  writeListing(ctx.db, applyPatch(readListing(ctx.db), args));
  return response(ctx.db);
});

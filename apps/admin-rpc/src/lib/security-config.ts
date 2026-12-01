// Persisted security toggles that aren't container env (so they don't ride the
// managed-env / loadout machinery). Stored in the singleton `settings` table,
// same as the managed-env cache.
//
// The network-hardening switch is split into DESIRED and APPLIED, like the
// managed-env cache: `security.networkHardening` is what the operator wants;
// `security.networkHardeningApplied` records what was last reconciled into
// paper-global.yml by a recreate. Reporting them separately keeps the posture
// honest — a fresh server (no recreate yet) or a toggle whose recreate hasn't
// run shows "pending" instead of falsely claiming the profile is in effect.

import { eq } from "drizzle-orm";
import { settings } from "@beacon/shared/db";
import type { DB } from "../db/client.js";

const NETWORK_HARDENING_KEY = "security.networkHardening";
const NETWORK_HARDENING_APPLIED_KEY = "security.networkHardeningApplied";

// On by default: a fresh, internet-exposed server should be protected without
// the operator having to opt in.
export function isNetworkHardeningEnabled(db: DB): boolean {
  return readEnabled(db, NETWORK_HARDENING_KEY, true);
}

export function setNetworkHardeningEnabled(db: DB, enabled: boolean): void {
  writeEnabled(db, NETWORK_HARDENING_KEY, enabled);
}

// null = never reconciled into paper-global.yml yet (no recreate has run), so
// the desired profile is not actually in effect.
export function getNetworkHardeningApplied(db: DB): boolean | null {
  const row = db
    .select({ valueJson: settings.valueJson })
    .from(settings)
    .where(eq(settings.key, NETWORK_HARDENING_APPLIED_KEY))
    .limit(1)
    .all()[0];
  if (!row) return null;
  try {
    return (JSON.parse(row.valueJson) as { enabled?: unknown }).enabled === true;
  } catch {
    return null;
  }
}

export function setNetworkHardeningApplied(db: DB, enabled: boolean): void {
  writeEnabled(db, NETWORK_HARDENING_APPLIED_KEY, enabled);
}

function readEnabled(db: DB, key: string, fallback: boolean): boolean {
  const row = db
    .select({ valueJson: settings.valueJson })
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1)
    .all()[0];
  if (!row) return fallback;
  try {
    return (JSON.parse(row.valueJson) as { enabled?: unknown }).enabled !== false;
  } catch {
    return fallback;
  }
}

function writeEnabled(db: DB, key: string, enabled: boolean): void {
  const valueJson = JSON.stringify({ enabled });
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, key))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson, updatedAt: new Date() })
      .where(eq(settings.key, key))
      .run();
  } else {
    db.insert(settings).values({ key, valueJson }).run();
  }
}

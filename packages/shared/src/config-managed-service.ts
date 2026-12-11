// Which config sections a `beacon.yaml` manages, stored in the settings table.
// admin-rpc enforces the lock; web reads the same row to show who owns a page.

import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";

import { settings } from "./db/index.js";
import type * as schema from "./db/index.js";
import { CONFIG_MANAGED_SECTIONS } from "./rpc/verbs.js";

export type ConfigManagedDb = BetterSQLite3Database<typeof schema>;
export type ConfigManagedSection = (typeof CONFIG_MANAGED_SECTIONS)[number];

const CONFIG_MANAGED_KEY = "config.managed";

const storedSchema = z.object({
  sections: z.array(z.string()).default([]),
  source: z.string().nullable().default(null),
  updatedByUserId: z.string().nullable().default(null),
});

export type ConfigManaged = {
  sections: ConfigManagedSection[];
  source: string | null;
  updatedAt: number | null;
  updatedByUserId: string | null;
};

const EMPTY: ConfigManaged = {
  sections: [],
  source: null,
  updatedAt: null,
  updatedByUserId: null,
};

function isSection(value: string): value is ConfigManagedSection {
  return (CONFIG_MANAGED_SECTIONS as readonly string[]).includes(value);
}

export function getConfigManaged(db: ConfigManagedDb): ConfigManaged {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, CONFIG_MANAGED_KEY))
    .limit(1)
    .all()[0];
  if (!row) return EMPTY;
  try {
    const parsed = storedSchema.parse(JSON.parse(row.valueJson));
    return {
      // A section a newer build wrote and this one doesn't know is dropped,
      // never treated as locking something unrelated.
      sections: parsed.sections.filter(isSection),
      source: parsed.source,
      updatedAt: row.updatedAt.getTime(),
      updatedByUserId: parsed.updatedByUserId,
    };
  } catch {
    return EMPTY;
  }
}

export function setConfigManaged(
  db: ConfigManagedDb,
  input: { sections: readonly ConfigManagedSection[]; source: string | null; userId: string },
): ConfigManaged {
  const sections = [...new Set(input.sections)].sort();
  const valueJson = JSON.stringify({
    sections,
    source: input.source?.trim() || null,
    updatedByUserId: input.userId,
  });
  const updatedAt = new Date();
  db.insert(settings)
    .values({ key: CONFIG_MANAGED_KEY, valueJson, updatedAt })
    .onConflictDoUpdate({ target: settings.key, set: { valueJson, updatedAt } })
    .run();
  return getConfigManaged(db);
}

export function isConfigManaged(db: ConfigManagedDb, section: ConfigManagedSection): boolean {
  return getConfigManaged(db).sections.includes(section);
}

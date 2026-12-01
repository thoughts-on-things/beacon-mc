import "server-only";

import { eq } from "drizzle-orm";
import { settings as appSettings } from "@beacon/shared/db";
import { db } from "@/db/client";
import {
  DEFAULT_ONBOARDING_SETTINGS,
  ONBOARDING_SETTINGS_KEY,
  type OnboardingSettings,
  normalizeOnboardingSettings,
} from "./onboarding-settings-policy";

export function getOnboardingSettings(): OnboardingSettings {
  const row = db
    .select({ valueJson: appSettings.valueJson })
    .from(appSettings)
    .where(eq(appSettings.key, ONBOARDING_SETTINGS_KEY))
    .limit(1)
    .all()[0];

  if (!row) return DEFAULT_ONBOARDING_SETTINGS;

  try {
    return normalizeOnboardingSettings(JSON.parse(row.valueJson));
  } catch {
    return DEFAULT_ONBOARDING_SETTINGS;
  }
}

export function upsertOnboardingSettings(value: OnboardingSettings): void {
  const normalized = normalizeOnboardingSettings(value);
  const valueJson = JSON.stringify(normalized);
  const updatedAt = new Date();

  db.insert(appSettings)
    .values({
      key: ONBOARDING_SETTINGS_KEY,
      valueJson,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: {
        valueJson,
        updatedAt,
      },
    })
    .run();
}

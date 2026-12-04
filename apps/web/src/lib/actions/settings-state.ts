/**
 * Non-action exports for the settings server actions. Lives in its own file
 * because a `"use server"` module may only export async functions: a type
 * alias or a constant in `settings.ts` would crash the dev server at parse
 * time with "A 'use server' file can only export async functions".
 */

import type { BeaconProfile } from "@thoughts-on-things/beacon-protocol/management";

export interface SettingsSaveState {
  ok: boolean;
  /** Bumped on every save so the form can key its confirmation on it
   *  (back-to-back saves of identical values still flash a fresh banner). */
  savedAt: number;
  error?: string;
  atlas?: {
    listed?: boolean;
    profile?: BeaconProfile;
  };
}

export const INITIAL_SETTINGS_SAVE: SettingsSaveState = {
  ok: false,
  savedAt: 0,
};

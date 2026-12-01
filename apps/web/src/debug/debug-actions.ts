"use server";

import { redirect } from "next/navigation";
import { endSession, establishSession } from "@/lib/sessions";
import { assertDebugMode } from "./is-debug";
import { DEBUG_PERSONAS, type DebugPersona } from "./personas";

const PERSONA_BY_KEY: Record<string, DebugPersona> = Object.fromEntries(
  DEBUG_PERSONAS.map((p) => [p.key, p]),
);

/**
 * Signs the viewer in as a seeded persona by minting a first-party session for
 * the persona's stable `userId`. There is no parallel session shape:
 * production `getCurrentUser` reads the resulting `app_session` row exactly as
 * it would for any other signed-in user. Better Auth and Microsoft are not
 * involved — this is a local dev shortcut past the Atlas round-trip.
 *
 * Gated by `BEACON_DEBUG_MENU=1` (set only by `scripts/beacon-dev.sh`). The
 * persona key must match one of the five hard-coded entries.
 */
export async function signInAsPersona(formData: FormData): Promise<void> {
  assertDebugMode();
  const key = String(formData.get("key") ?? "");
  const persona = PERSONA_BY_KEY[key];
  if (!persona) {
    throw new Error(`unknown debug persona: ${key}`);
  }

  // Clear any prior session so the new sign-in starts from a clean cookie.
  await endSession();
  await establishSession(persona.userId);
  redirect("/");
}

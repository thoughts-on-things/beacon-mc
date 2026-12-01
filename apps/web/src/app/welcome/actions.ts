"use server";

import { cookies } from "next/headers";
import { WELCOME_COOKIE, welcomeCookieOptions } from "@/lib/welcome-cookie";

/**
 * Clear the one-time welcome marker so the arrival climax can never replay on
 * refresh, back, or a shared URL. Invoked by the arrival screen on mount; the
 * cookie's short TTL is the backstop if that call never lands.
 */
export async function dismissWelcome(): Promise<void> {
  (await cookies()).set(WELCOME_COOKIE, "", welcomeCookieOptions(0));
}

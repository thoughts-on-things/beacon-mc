// Shared types, constants, and helpers for the /join onboarding experience.
// Pure module (no "use client") so the orchestrator, ticket chrome, and act
// panes can all import it without pulling in a component boundary.

// localStorage keys for the visitor's onboarding preferences. Shared so the
// /join ticket and the /welcome arrival read/write the SAME keys — the
// mute/reduce-motion choices made on the ticket carry over to the climax.
export const MUTE_KEY = "beacon.join.muted";
export const MOTION_KEY = "beacon.join.reduced-motion";

/** The three acts of the onboarding wizard. */
export type Act = "ticket" | "identity" | "account";

/**
 * Which surface the ticket UI is mounted on. `invite` is the standard
 * /join flow; `claim` is the first-deploy admin-claim flow at /claim.
 * Drives copy + the submit button label.
 */
export type JoinExperienceMode = "invite" | "claim";

/** Clamp `n` into the inclusive range [min, max]. */
export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

// Typed bezier tuple mirroring `--ease-emphasized`; re-exported from
// @thoughts-on-things/beacon-ui so every motion/react surface shares one definition.
export { EASE_EMPHASIZED as EASE_OUT } from "@thoughts-on-things/beacon-ui";

/** Maps a server-action error code to human copy for the join form. */
export function errorLabel(error: string): string {
  const labels: Record<string, string> = {
    "already-claimed": "An admin account already exists. Sign in instead.",
    "invite-required": "Enter an invite code before signing in for the first time.",
    "missing-code": "Enter the invite code exactly as it was sent to you.",
    "missing-token": "Open the legacy invite URL exactly as it was sent to you.",
    "not-found": "That invite code is not active.",
    revoked: "That invite code is not active.",
    expired: "That invite code is not active.",
    used: "That invite code is not active.",
    "minecraft-profile-missing":
      "That Microsoft account does not have a Minecraft Java profile.",
    "minecraft-profile-failed":
      "Minecraft profile verification failed. Try again in a moment.",
    "xbox-profile-failed":
      "Couldn't read that Xbox account's gamertag. Try again in a moment.",
    "minecraft-profile-taken":
      "That Minecraft profile is already linked to another Beacon account.",
    "microsoft-token-missing": "Minecraft login expired. Try again.",
    "oauth-failed": "Microsoft sign-in failed. Try again.",
    "oauth-session-missing": "The sign-in session expired. Try again.",
    // Returned by Atlas / the callback when a sign-in hop goes stale.
    "login-expired": "That sign-in expired or was already finished. Start it again below.",
    "state-mismatch": "The sign-in could not be verified. Try again.",
    access_denied: "Sign-in was cancelled.",
    "account-create-failed": "Couldn't create your Beacon account. Try again.",
    "public-join-disabled": "This Beacon is not currently open to public joins.",
    "public-join-unavailable": "Beacon couldn't confirm public join settings. Try again shortly.",
  };
  return labels[error] ?? "Sign-in failed. Try again.";
}

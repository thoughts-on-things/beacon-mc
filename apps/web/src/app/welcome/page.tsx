import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { getCurrentUser } from "@/lib/session";
import { getOnboardingSettings } from "@/lib/onboarding-settings";
import { WELCOME_COOKIE } from "@/lib/welcome-cookie";
import { WelcomeArrival } from "./welcome-arrival";

export const dynamic = "force-dynamic";

/**
 * The arrival screen after a successful Minecraft login through a ticket flow.
 * It plays the one-shot "ticket redeemed" climax, then settles on the viewer's
 * real status — admitted vs. seat-held — and forwards on.
 *
 * Guarded three ways so it never shows a celebration that isn't earned:
 *  - no session  → /join (nothing was redeemed)
 *  - no one-time welcome marker → straight to the status destination (this is a
 *    refresh/bookmark/share, not a fresh redemption)
 *  - revoked     → /pending, which explains the revocation (no false fanfare)
 */
export default async function WelcomePage() {
  const me = await getCurrentUser();
  if (!me) redirect("/join");

  const marker = (await cookies()).get(WELCOME_COOKIE)?.value;
  const status = me.profile.status;
  const dest = status === "approved" ? "/" : "/pending";

  // No marker, or a status with no celebration to give: skip straight through.
  if (!marker || status === "revoked") redirect(dest);

  const settings = getOnboardingSettings();
  const name = me.profile.mcUsername ?? me.session.user.name ?? "player";
  const skinSeed = me.profile.mcUuid ?? me.profile.mcUsername ?? null;

  return (
    <WelcomeArrival
      name={name}
      skinSeed={skinSeed}
      status={status === "approved" ? "approved" : "pending"}
      dest={dest}
      serverName={settings.serverName}
    />
  );
}

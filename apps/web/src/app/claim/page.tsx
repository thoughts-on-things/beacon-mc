import { ShieldX } from "lucide-react";

import {
  adminExists,
  checkAdminClaimToken,
} from "@beacon/shared/admin-claim-service";
import { db } from "@/db/client";
import { getOnboardingLive } from "@/lib/onboarding-live";
import { getOnboardingSettings } from "@/lib/onboarding-settings";
import { getServerInfo } from "@/lib/server-info";
import { isAtlasAuthConfigured } from "@/lib/atlas-auth";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@thoughts-on-things/beacon-ui";
import { JoinExperience } from "../join/join-experience";

export const dynamic = "force-dynamic";

type Search = { token?: string; error?: string };

// First-deploy admin claim. The token is generated and printed by
// admin-rpc on each unclaimed startup; the operator copies the latest URL
// out of the container logs. We reuse the join ticket UX with
// admin-specific copy so the first impression feels of a piece with the
// rest of the app rather than a hidden config back door.
export default async function ClaimPage(props: {
  searchParams: Promise<Search>;
}) {
  const sp = await props.searchParams;
  const token = sp.token ?? "";

  if (adminExists(db)) {
    return (
      <DeadEnd
        title="Already claimed"
        copy="An admin account exists. Sign in instead."
        signInOnly
      />
    );
  }

  const gate = checkAdminClaimToken(db, token);
  if (!gate.ok) {
    return (
      <DeadEnd
        title={deadEndTitle(gate.reason)}
        copy={deadEndCopy(gate.reason)}
      />
    );
  }

  const baseSettings = getOnboardingSettings();
  // Override the onboarding copy with admin-claim wording. The DB-backed
  // /admin/server/config settings are still authoritative for serverName
  // and checklist — admins typically curate those before sharing /join,
  // and reusing them here keeps the claim ticket consistent with the rest
  // of the brand presentation.
  const onboarding = {
    ...baseSettings,
    joinEyebrow: "First deploy",
    joinTitle: "Claim your beacon",
    joinCopy:
      "This is the one-shot admin claim. Sign in with the Microsoft account that owns your Minecraft Java profile, then land in the dashboard with full admin access. The token is good for one use - share it with care.",
  };
  const serverInfo = getServerInfo();
  const live = await getOnboardingLive();
  const minecraftAuthConfigured = isAtlasAuthConfigured();

  return (
    <JoinExperience
      onboarding={onboarding}
      versionLabel={serverInfo.versionLabel}
      live={live}
      initialError={sp.error ?? null}
      mode="claim"
      minecraftAuthConfigured={minecraftAuthConfigured}
      startUrl={`/auth/atlas/start?flow=claim&token=${encodeURIComponent(token)}`}
    />
  );
}

function DeadEnd({
  title,
  copy,
  signInOnly = false,
}: {
  title: string;
  copy: string;
  signInOnly?: boolean;
}) {
  return (
    <main className="app-bg grid min-h-dvh place-items-center px-4 py-12">
      <section className="surface w-full max-w-md p-6 sm:p-8">
        <div className="mb-4">
          <BrandMark badge="admin" />
        </div>
        <p className="inline-flex items-center gap-1.5 rounded-block border border-warning/45 bg-warning/10 px-2.5 py-1 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-warning shadow-(--shadow-block-sm)">
          {signInOnly ? "Already claimed" : "Token required"}
        </p>
        <h1 className="mt-3 font-display text-3xl font-semibold leading-[1.05] text-foreground text-balance">
          {title}
        </h1>
        <p className="mt-3 text-base leading-relaxed text-muted-foreground text-pretty">
          {copy}
        </p>
        <div className="mt-7">
          <Button asChild variant="secondary">
            <a href="/sign-in">
              <ShieldX className="opacity-80" />
              Sign in instead
            </a>
          </Button>
        </div>
      </section>
    </main>
  );
}

function deadEndTitle(reason: string): string {
  if (reason === "missing-token") return "No claim token";
  if (reason === "no-claim") return "No claim pending";
  if (reason === "invalid-token") return "Invalid claim token";
  return "Claim not valid";
}

function deadEndCopy(reason: string): string {
  if (reason === "missing-token") {
    return "Open the latest claim URL printed by admin-rpc. Run `docker compose logs admin-rpc` on the host to find it.";
  }
  if (reason === "no-claim") {
    return "No claim token is currently provisioned. Restart admin-rpc to generate a fresh one if no admin exists yet.";
  }
  if (reason === "invalid-token") {
    return "That token doesn't match the latest URL printed on admin-rpc startup. Double-check the full URL, or restart admin-rpc to rotate it.";
  }
  return "Check the URL or restart admin-rpc to provision a new claim token.";
}

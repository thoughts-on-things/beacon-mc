import type { Metadata } from "next";
import { inArray } from "drizzle-orm";

import { inviteLinks } from "@beacon/shared/db";
import { db } from "@/db/client";
import { joinInviteGate } from "@/lib/invite-policy";
import {
  inviteCredentialHashes,
} from "@/lib/invite-tokens";
import { signInviteJoinTicket } from "@/lib/invite-join-ticket";
import { checkInviteCodeRateLimit } from "@/lib/invite-rate-limit";
import { getOnboardingLive } from "@/lib/onboarding-live";
import { getOnboardingSettings } from "@/lib/onboarding-settings";
import type { OnboardingSettings } from "@/lib/onboarding-settings-policy";
import { getServerInfo } from "@/lib/server-info";
import { isAtlasAuthConfigured } from "@/lib/atlas-auth";
import { getBeaconManagement } from "@/lib/atlas-management";
import type { ManagementView } from "@thoughts-on-things/beacon-protocol/management";
import { errorLabel as authErrorLabel } from "./join-shared";
import { JoinExperience } from "./join-experience";
import {
  InviteCodeExperience,
  type InviteCodeDetails,
} from "./invite-code-experience";

type Search = { code?: string; token?: string; error?: string };

export const dynamic = "force-dynamic";

// ---------------------------------------------------------------------------
// Metadata — used by crawlers (iMessage, Discord, Slack) to render link cards.
//
// The OG image URL intentionally omits the invite code: crawlers cache image
// URLs at the CDN level, so embedding the code would leak it to third-party
// logs. The preview is generic and branded; the code is typed on the page.
// ---------------------------------------------------------------------------
export async function generateMetadata(): Promise<Metadata> {
  const settings = getOnboardingSettings();
  const title = settings.joinTitle ?? `Join ${settings.serverName}`;
  const description =
    settings.serverDescription ??
    "Enter your invite code to join a private Minecraft server.";

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      images: [
        {
          url: "/api/og/invite",
          width: 1200,
          height: 630,
          alt: `Invitation to join ${settings.serverName}`,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["/api/og/invite"],
    },
  };
}

export default async function JoinPage(props: {
  searchParams: Promise<Search>;
}) {
  const sp = await props.searchParams;
  const credential = sp.code ?? sp.token ?? "";
  const isLegacyToken = !sp.code && !!sp.token;
  const onboarding = getOnboardingSettings();
  const serverInfo = getServerInfo();

  let invite: typeof inviteLinks.$inferSelect | null = null;
  let rateLimitMessage: string | null = null;

  if (credential.trim()) {
    const limit = await checkInviteCodeRateLimit();
    if (!limit.ok) {
      const minutes = Math.ceil(limit.retryAfterSeconds / 60);
      rateLimitMessage = `Too many invite attempts. Try again in ${minutes} minute${
        minutes === 1 ? "" : "s"
      }.`;
    } else {
      invite = findInviteByCredential(credential);
    }
  }

  const gate = joinInviteGate(credential, invite);

  if (!gate.ok) {
    return (
      <CodeEntryLanding
        onboarding={onboarding}
        versionLabel={serverInfo.versionLabel}
        initialCode={sp.code ?? ""}
        error={rateLimitMessage ?? joinPageError(sp.error, credential, gate.reason)}
      />
    );
  }

  const live = await getOnboardingLive();
  const minecraftAuthConfigured = isAtlasAuthConfigured();
  const startUrl = isLegacyToken
    ? `/auth/atlas/start?flow=join&token=${encodeURIComponent(credential)}`
    : `/auth/atlas/start?flow=join&ticket=${encodeURIComponent(
        await signInviteJoinTicket(invite!.id),
      )}`;

  return (
    <JoinExperience
      onboarding={onboarding}
      versionLabel={serverInfo.versionLabel}
      live={live}
      initialError={sp.error ?? null}
      mode="invite"
      minecraftAuthConfigured={minecraftAuthConfigured}
      startUrl={startUrl}
    />
  );
}

function findInviteByCredential(
  credential: string,
): typeof inviteLinks.$inferSelect | null {
  const hashes = inviteCredentialHashes(credential);
  if (hashes.length === 0) return null;
  return (
    db
      .select()
      .from(inviteLinks)
      .where(inArray(inviteLinks.credentialHash, hashes))
      .limit(1)
      .all()[0] ?? null
  );
}

async function publicJoinDetails(
  onboarding: OnboardingSettings,
  versionLabel: string,
): Promise<InviteCodeDetails> {
  const view = await getBeaconManagement();
  const publicAtlas = view?.listed && view.status === "active" ? view : null;
  const profile = publicAtlas?.profile;
  return {
    serverName: profile?.name ?? onboarding.serverName,
    description:
      profile?.description || onboarding.serverDescription || onboarding.joinCopy,
    rules:
      profile?.rules.length && publicAtlas
        ? profile.rules.slice(0, 3)
        : onboarding.checklist.slice(0, 3).map((item) => `${item.title}: ${item.body}`),
    facts: [
      {
        label: "Access",
        value: profile?.joinPolicy === "open" ? "Open" : "Invite code",
      },
      { label: "Version", value: versionLabel },
      {
        label: "Atlas",
        value: publicAtlas ? "Listed" : "Private",
      },
      publicAtlas?.snapshot
        ? {
            label: "Online",
            value: `${publicAtlas.snapshot.playersOnline}/${publicAtlas.snapshot.playersMax}`,
          }
        : null,
    ].filter((item): item is { label: string; value: string } => Boolean(item)),
    privacy: privacySignals(publicAtlas),
    openAccess: profile?.joinPolicy === "open",
  };
}

function privacySignals(view: ManagementView | null) {
  if (!view) {
    return [
      { kind: "locked" as const, label: "Map", value: "Hidden until approval" },
      { kind: "locked" as const, label: "Roster", value: "Hidden until approval" },
      { kind: "locked" as const, label: "Activity", value: "Hidden until approval" },
    ];
  }
  const privacy = view.profile.privacy;
  return [
    {
      kind: "map" as const,
      label: "Map",
      value: privacy.coords === "public" ? "Public preview" : "Members only",
    },
    {
      kind: "roster" as const,
      label: "Roster",
      value:
        privacy.roster === "public" && view.profile.consentRoster
          ? "Public"
          : "Members only",
    },
    {
      kind: "activity" as const,
      label: "Activity",
      value:
        privacy.activity === "public" && view.profile.consentActivity
          ? "Public"
          : "Members only",
    },
  ];
}

async function CodeEntryLanding({
  onboarding,
  versionLabel,
  initialCode,
  error,
}: {
  onboarding: OnboardingSettings;
  versionLabel: string;
  initialCode: string;
  error: string | null;
}) {
  const details = await publicJoinDetails(onboarding, versionLabel);

  return (
    <InviteCodeExperience
      onboarding={onboarding}
      details={details}
      initialCode={initialCode}
      error={error}
    />
  );
}

function joinPageError(
  authError: string | undefined,
  credential: string,
  reason: string,
): string | null {
  if (authError) return authErrorLabel(authError);
  if (!credential.trim() || reason === "missing-code") return null;
  return "That invite code is not active. Check the characters or ask the admin for a new code.";
}

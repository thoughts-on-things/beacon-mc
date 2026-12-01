import { TriangleAlert } from "lucide-react";

import {
  adminExists,
  getStoredAdminClaim,
} from "@beacon/shared/admin-claim-service";
import { isBedrockSignInAccepted } from "@beacon/shared/bedrock-crossplay-service";
import { db } from "@/db/client";
import { AuthShell } from "@/components/app-chrome";
import { MinecraftAuthButton } from "@/components/minecraft-auth-button";
import { isAtlasAuthConfigured } from "@/lib/atlas-auth";

export default async function SignInPage(props: {
  searchParams: Promise<{ error?: string }>;
}) {
  const sp = await props.searchParams;

  // First-deploy guard: when no admin exists, sign-in is a dead end. The
  // claim flow is at /claim?token=... and the operator finds the latest URL
  // in admin-rpc's startup logs. We surface a callout rather than silently
  // bouncing because operators occasionally arrive at /sign-in first.
  const hasAdmin = adminExists(db);
  const claimPending = !hasAdmin && getStoredAdminClaim(db) !== null;

  if (!hasAdmin) {
    return (
      <AuthShell
        eyebrow="First deploy"
        title="No admin yet"
        description={
          <>
            This beacon hasn&apos;t been claimed. The one-time admin claim
            link was printed by the privileged service on its latest start:
            run{" "}
            <code className="rounded bg-muted/70 px-1 py-0.5 font-mono text-[0.78em] text-text-secondary">
              docker compose logs admin-rpc
            </code>{" "}
            on the host and look for{" "}
            <span className="font-pixel text-xs uppercase tracking-[0.16em] text-primary">
              ADMIN CLAIM LINK
            </span>
            . The URL ends in <code>/claim?token=…</code>.
          </>
        }
      >
        <p
          className={
            claimPending
              ? "inline-flex items-start gap-2 rounded-block border border-primary/45 bg-primary/10 px-3 py-2.5 text-sm text-foreground"
              : "inline-flex items-start gap-2 rounded-block border border-warning/45 bg-warning/10 px-3 py-2.5 text-sm text-warning"
          }
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            {claimPending
              ? "A claim token is active. Anyone with the latest URL above can claim the admin account; restarting admin-rpc rotates it."
              : "No claim token is provisioned. Restart admin-rpc to generate one."}
          </span>
        </p>
      </AuthShell>
    );
  }

  const minecraftAuthConfigured = isAtlasAuthConfigured();
  const bedrock = isBedrockSignInAccepted(db);

  return (
    <AuthShell
      title="Sign in to Beacon"
      description={
        bedrock
          ? "Use the Microsoft account you play Minecraft with, on Java or Bedrock."
          : "Use the Microsoft account that owns your Minecraft Java profile."
      }
    >
      <MinecraftAuthButton
        startUrl="/auth/atlas/start?flow=sign-in"
        disabled={!minecraftAuthConfigured}
      />
      {!minecraftAuthConfigured ? (
        <p className="mt-6 inline-flex items-start gap-2 rounded-block border border-warning/45 bg-warning/10 px-3 py-2.5 text-sm text-warning">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Minecraft login is unavailable right now.</span>
        </p>
      ) : null}

      {sp.error ? (
        <p className="mt-6 inline-flex items-start gap-2 rounded-block border border-destructive/45 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{errorLabel(sp.error)}</span>
        </p>
      ) : null}
    </AuthShell>
  );
}

function errorLabel(error: string): string {
  const labels: Record<string, string> = {
    "no-account":
      "No Beacon account is linked to that Minecraft profile yet. Enter an invite code to join first.",
    "public-join-disabled": "This Beacon is not currently open to public joins.",
    "public-join-unavailable":
      "Beacon couldn't confirm public join settings. Try again shortly.",
    "auth-unconfigured": "Minecraft login isn't configured for this Beacon yet.",
    "login-expired":
      "That sign-in expired or was already finished. Tap Continue with Minecraft to start a fresh one.",
    "state-mismatch": "The sign-in could not be verified. Try again.",
    access_denied: "Sign-in was cancelled.",
    "broker-unreachable": "Couldn't reach the Minecraft login service. Try again shortly.",
    "token-exchange-failed": "Minecraft login failed to complete. Try again.",
    "minecraft-profile-missing":
      "That Microsoft account does not have a Minecraft Java profile.",
    "minecraft-profile-failed":
      "Minecraft profile verification failed. Try again in a moment.",
    "xbox-profile-failed":
      "Couldn't read that Xbox account's gamertag. Try again in a moment.",
    "assertion-invalid-signature": "The login response could not be verified. Try again.",
    "assertion-expired": "The login response expired. Try again.",
    "assertion-nonce-mismatch": "The login could not be verified. Try again.",
  };
  return labels[error] ?? "Sign-in failed. Try again.";
}

import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { db } from "@/db/client";
import { activeClientPackSummary } from "@/lib/client-pack";
import { getCurrentUser } from "@/lib/session";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { PENDING_CARD_DISMISSED_COOKIE } from "@/lib/pending-preferences";
import { PendingCanvas } from "@/components/pending-canvas";
import { signOut } from "@/lib/actions/session";
import { AuthShell } from "@/components/app-chrome";
import { Button } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

function deriveGreeting(name: string | null | undefined): string {
  if (name && name.trim()) return name.trim();
  return "friend";
}

export default async function PendingPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/join");
  if (me.profile.status === "approved") redirect("/");
  if (me.profile.status === "revoked") {
    return <RevokedAccess signOutAction={signOut} />;
  }

  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);
  const clientPack = activeClientPackSummary(db);
  const cardDismissed =
    (await cookies()).get(PENDING_CARD_DISMISSED_COOKIE)?.value === "1";

  return (
    <PendingCanvas
      greetingName={deriveGreeting(
        me.profile.mcUsername ?? me.session.user.name,
      )}
      joinModel={joinModel}
      clientPack={clientPack}
      initialCardDismissed={cardDismissed}
      signOutAction={signOut}
    />
  );
}

function RevokedAccess({
  signOutAction,
}: {
  signOutAction: (formData: FormData) => Promise<void>;
}) {
  return (
    <AuthShell
      eyebrow="Access inactive"
      title="This invite is no longer active."
      description={
        <>
        Ask the server admin for a fresh invite if you think this was a
        mistake.
        </>
      }
    >
      <form action={signOutAction}>
        <Button type="submit" variant="secondary">
          Sign out
        </Button>
      </form>
    </AuthShell>
  );
}

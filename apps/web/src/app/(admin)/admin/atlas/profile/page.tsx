import { Globe, TriangleAlert } from "lucide-react";

import { isAtlasAuthConfigured } from "@/lib/atlas-auth";
import { getBeaconManagement } from "@/lib/atlas-management";
import { PageHeader } from "@/components/app-chrome";
import { ProfileEditor } from "./profile-editor";
import {
  Button,
  Card,
  CardContent,
} from "@thoughts-on-things/beacon-ui";
import Link from "next/link";

export const dynamic = "force-dynamic";

/**
 * The profile editor: every operator-typed field Atlas owns about this
 * beacon's listing. Renders from the live `ManagementView.profile` and submits
 * each section through the Atlas-authenticated `updateAtlasProfile` action.
 */
export default async function AtlasProfilePage() {
  const configured = isAtlasAuthConfigured();
  const view = configured ? await getBeaconManagement() : null;

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Globe className="size-3.5" /> Atlas
          </>
        }
        title="Listing profile"
        description="Edit the Atlas card, profile page, access mode, and privacy."
      />

      {view ? (
        <ProfileEditor profile={view.profile} />
      ) : (
        <Card>
          <CardContent className="flex flex-col items-start gap-3 py-8">
            <span className="grid size-10 place-items-center rounded-block border border-warning/45 bg-warning/10 text-warning">
              <TriangleAlert className="size-5" aria-hidden />
            </span>
            <div className="space-y-1">
              <p className="font-display text-sm font-semibold text-foreground">
                {configured
                  ? "Atlas listing unavailable"
                  : "Minecraft login isn't configured"}
              </p>
              <p className="max-w-prose text-sm leading-relaxed text-text-secondary">
                {configured
                  ? "Check Atlas connectivity, then refresh."
                  : "Register this beacon from the Overview tab first."}
              </p>
            </div>
            <Button asChild variant="secondary" size="sm">
              <Link href="/admin/atlas">Back to overview</Link>
            </Button>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

import type { ReactNode } from "react";
import {
  Flag,
  Globe,
  KeyRound,
  Radio,
  Terminal,
  TriangleAlert,
} from "lucide-react";

import {
  atlasRedirectUri,
  authClientId,
  isAtlasAuthConfigured,
} from "@/lib/atlas-auth";
import {
  getAtlasListing,
  getPublisherStatus,
  setAtlasSlug,
} from "@/lib/atlas-listing";
import { getBeaconManagement } from "@/lib/atlas-management";
import { PageHeader } from "@/components/app-chrome";
import { DirectoryListingForm } from "./directory-listing-form";
import { MapPublishForm } from "./map-publish-form";
import { ReportsInbox } from "./reports-inbox";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatusDot,
} from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

export default async function AtlasOverviewPage() {
  const configured = isAtlasAuthConfigured();
  const listing = getAtlasListing();
  const publisher = getPublisherStatus();
  // The live management view. Null when auth isn't configured or Atlas is
  // unreachable; every section below degrades to a clear state.
  const view = configured ? await getBeaconManagement() : null;

  // Cache the slug whenever it changes so the `/b/<slug>` deep-link and globe
  // lookup survive an Atlas outage.
  if (view && view.slug && view.slug !== listing.slug) {
    setAtlasSlug(view.slug);
  }

  const clientId = view?.id ?? (configured ? safeClientId() : null);
  const redirectUri = view?.redirectUris[0] ?? safeRedirectUri();

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Globe className="size-3.5" /> Atlas
          </>
        }
        title="Public listing"
        description="Manage Atlas login, listing visibility, and the public profile."
      />

      {/* ── Login / registration health ──────────────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1.5">
              <CardTitle>
                <KeyRound className="mr-1.5 inline size-4 align-[-2px]" />
                Minecraft login
              </CardTitle>
              <CardDescription>
                Atlas credentials power Minecraft sign-in, heartbeat publishing,
                and listing edits.
              </CardDescription>
            </div>
            <Badge tone={configured ? "success" : "warning"}>
              {configured ? "Live" : "Not configured"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {configured ? (
            <div className="flex flex-wrap gap-x-8 gap-y-4">
              <CredField label="Client ID">
                {clientId ? (
                  <span className="break-all font-mono text-sm text-foreground">
                    {clientId}
                  </span>
                ) : (
                  <span className="text-sm text-text-faint">—</span>
                )}
              </CredField>
              <CredField label="Redirect URI">
                {redirectUri ? (
                  <span className="break-all font-mono text-sm text-foreground">
                    {redirectUri}
                  </span>
                ) : (
                  <span className="text-sm text-text-faint">—</span>
                )}
              </CredField>
            </div>
          ) : (
            <div className="flex flex-col gap-3 rounded-block border border-warning/45 bg-warning/8 p-3.5">
              <div className="flex items-start gap-2.5">
                <TriangleAlert
                  className="mt-0.5 size-4 shrink-0 text-warning"
                  aria-hidden
                />
                <p className="text-sm leading-relaxed text-text-secondary">
                  Register this beacon with Atlas, then restart so it picks up
                  the new credentials.
                </p>
              </div>
              <ol className="flex flex-col gap-1.5">
                <RemediationStep>beacon auth register</RemediationStep>
                <RemediationStep>beacon restart</RemediationStep>
              </ol>
            </div>
          )}
          {configured && !view ? (
            <p className="flex items-start gap-2 rounded-block border border-warning/40 bg-warning/8 px-3 py-2 text-xs leading-relaxed text-text-secondary">
              <TriangleAlert
                className="mt-0.5 size-3.5 shrink-0 text-warning"
                aria-hidden
              />
              Couldn&apos;t reach Atlas to confirm this beacon&apos;s record.
              Listing controls may be limited until Atlas responds.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {/* ── Public listing toggle ────────────────────────────────────── */}
      <DirectoryListingForm
        configured={configured}
        initialListed={listing.enabled}
        view={view}
      />

      <MapPublishForm
        configured={configured}
        initialEnabled={listing.enabled}
        initialPublishMap={listing.publishMap}
      />

      {!configured ? (
        <p className="mt-2 px-1 text-xs text-text-faint">
          Configure Minecraft login above before you can list this beacon.
        </p>
      ) : null}

      {/* ── Publisher status ─────────────────────────────────────────── */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>
            <Radio className="mr-1.5 inline size-4 align-[-2px]" /> Publisher
          </CardTitle>
          <CardDescription>
            Latest heartbeat publisher run.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {publisher?.lastRunAt ? (
            <div className="flex flex-wrap items-center gap-2.5 text-sm text-text-secondary">
              <StatusDot
                tone={
                  publisher.lastStatus?.startsWith("sent")
                    ? "online"
                    : publisher.lastStatus?.startsWith("skipped")
                      ? "neutral"
                      : "warning"
                }
              />
              <span className="font-mono text-2xs">
                {publisher.lastStatus ?? "unknown"}
              </span>
              <span className="text-text-faint">
                · {publisher.lastRunAt.toLocaleString()}
              </span>
            </div>
          ) : (
            <p className="text-sm text-text-muted">
              No heartbeat has run yet.
            </p>
          )}
        </CardContent>
      </Card>

      {/* ── Reports ──────────────────────────────────────────────────── */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>
            <Flag className="mr-1.5 inline size-4 align-[-2px]" /> Reports
          </CardTitle>
          <CardDescription>
            Public reports for this listing. Moderation stays on Atlas.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ReportsInbox reports={view?.reports ?? []} />
        </CardContent>
      </Card>
    </section>
  );
}

/** A small uppercase-labelled state cell. */
function CredField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <p className="font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-text-faint">
        {label}
      </p>
      {children}
    </div>
  );
}

function RemediationStep({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <Terminal className="size-3.5 shrink-0 text-text-faint" aria-hidden />
      <code className="rounded-block bg-muted/50 px-2 py-1 font-mono text-xs text-foreground">
        {children}
      </code>
    </li>
  );
}

/** Read the configured client id without throwing if a piece is missing. */
function safeClientId(): string | null {
  try {
    return authClientId();
  } catch {
    return null;
  }
}

/** Read the derived redirect URI without throwing if PUBLIC_APP_URL is unset. */
function safeRedirectUri(): string | null {
  try {
    return atlasRedirectUri();
  } catch {
    return null;
  }
}

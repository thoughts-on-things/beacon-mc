import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowLeft,
  Download,
  ExternalLink,
  KeyRound,
  Monitor,
  Server,
  ShieldCheck,
} from "lucide-react";

import { getMapConfig } from "@beacon/shared/map-config-service";
import { Button, CopyButton, Mono, SectionLabel } from "@thoughts-on-things/beacon-ui";

import { AppChrome } from "@/components/app-chrome";
import { db } from "@/db/client";
import { requireApprovedUser } from "@/lib/auth-guards";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { listMapClientTokens, MAX_TOKENS_PER_USER } from "@/lib/map-client-token";
import { mapStreamEndpoint } from "@/lib/map-stream";
import { getServerInfo } from "@/lib/server-info";
import { MapConnections } from "./map-connections";

export const dynamic = "force-dynamic";

const VANTAGE_DOWNLOAD_URL = "https://vantage.beacon-mc.io/#desktop";
const VANTAGE_RELEASES_URL =
  "https://github.com/thoughts-on-things/vantage-mc/releases/latest";

// Everything a player needs to open this world in Vantage Desktop: one
// address per dimension, and a token they mint and revoke themselves.
//
// The addresses come from the dimensions that are actually streaming rather
// than from the three Beacon knows about — a beacon whose players have never
// been to the End has no End sidecar, and offering an address that answers 404
// would send them to test a connection that cannot work.
export default async function MapConnectPage() {
  const me = await requireApprovedUser();
  const config = getMapConfig(db);
  if (!config.mapDesktopClients) notFound();

  const origin = process.env.PUBLIC_APP_URL?.trim();
  const endpoint = origin ? mapStreamEndpoint(origin) : null;
  const connections = listMapClientTokens(me.session.user.id).map((row) => ({
    id: row.id,
    label: row.label,
    createdAt: row.createdAt.getTime(),
    lastSeenAt: row.lastSeenAt.getTime(),
    expiresAt: row.expiresAt.getTime(),
  }));

  return (
    <AppChrome
      me={me}
      active="map"
      joinModel={buildJoinInstructionsModel(me.profile, getServerInfo())}
    >
      <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
        <Link
          href="/map"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          Back to the map
        </Link>

        <div className="mt-4 flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-block border border-primary/40 bg-primary/10 text-primary shadow-(--shadow-block-sm)">
            <Monitor className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="font-display text-2xl font-semibold text-foreground">
              Open this world in Vantage Desktop
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              Stream this beacon&rsquo;s rendered map in the native Vantage app.
              The world stays on the server: your computer does not download a
              Minecraft save or render terrain locally.
            </p>
          </div>
        </div>

        <section className="mt-8">
          <SectionLabel index="01" label="Get Vantage Desktop" />
          <div className="mt-3 rounded-lg border border-border bg-card p-5 shadow-(--shadow-block-sm)">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h2 className="font-display text-lg font-semibold text-foreground">
                  Install the app for Windows, macOS, or Linux
                </h2>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  Use the official download page to pick your platform. Vantage
                  publishes platform-specific installers on each release.
                </p>
              </div>
              <Button asChild className="shrink-0">
                <a
                  href={VANTAGE_DOWNLOAD_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Download />
                  Download Vantage
                </a>
              </Button>
            </div>
            <a
              href={VANTAGE_RELEASES_URL}
              target="_blank"
              rel="noreferrer"
              className="mt-3 inline-flex items-center gap-1.5 text-xs text-text-faint transition-colors hover:text-foreground"
            >
              Prefer a specific installer? Browse the latest release assets
              <ExternalLink className="size-3" aria-hidden />
            </a>
          </div>
        </section>

        <section className="mt-8">
          <SectionLabel index="02" label="Connect Vantage" />
          <p className="mt-2 text-sm text-muted-foreground">
            Pair once per device. Vantage will ask you to confirm this Beacon
            before it receives a map-only credential.
          </p>
          <div className="mt-3">
            <MapConnections
              connections={connections}
              atCap={connections.length >= MAX_TOKENS_PER_USER}
            />
          </div>
        </section>

        <section className="mt-8">
          <SectionLabel index="03" label="Advanced: manual connection" />
          <p className="mt-2 text-sm text-muted-foreground">
            New Vantage releases need only this one address for every available
            dimension. Manual tokens are available under Advanced above.
          </p>
          {endpoint ? (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-border px-3 py-2">
              <Mono className="min-w-0 flex-1 truncate text-xs">{endpoint}</Mono>
              <CopyButton value={endpoint} />
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              This Beacon has no public address configured. An admin can set one
              in server settings.
            </p>
          )}
        </section>

        <section className="mt-8 pb-6">
          <SectionLabel index="04" label="How pairing works" />
          <ol className="mt-3 grid gap-px overflow-hidden rounded-lg border border-border-strong bg-border-strong md:grid-cols-3">
            <ConnectStep
              icon={Server}
              number="1"
              title="Open Vantage"
              body="The button above creates a single-use, two-minute code and asks your browser to open the app."
            />
            <ConnectStep
              icon={KeyRound}
              number="2"
              title="Confirm the server"
              body="Vantage shows this Beacon's verified discovery name and address before it redeems anything."
            />
            <ConnectStep
              icon={Monitor}
              number="3"
              title="Stream every dimension"
              body="One saved server opens the Overworld, Nether, and End dimensions that are currently available."
            />
          </ol>

          <div className="mt-4 flex items-start gap-3 rounded-lg border border-primary/35 bg-primary/8 p-4">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
            <div>
              <h2 className="font-display text-sm font-semibold text-foreground">
                What the connection can access
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                The token is only a map grant: it cannot join Minecraft, open
                the Beacon dashboard, run commands, or read files outside the
                advertised map. Vantage stores it in its native process and
                refuses redirects so the credential is not replayed to another
                server. Revoking it here stops future map reads.
              </p>
            </div>
          </div>
        </section>
      </div>
    </AppChrome>
  );
}

function ConnectStep({
  icon: Icon,
  number,
  title,
  body,
}: {
  icon: typeof Server;
  number: string;
  title: string;
  body: string;
}) {
  return (
    <li className="bg-card p-4">
      <div className="flex items-center gap-2">
        <span className="grid size-7 place-items-center rounded-block border border-primary/35 bg-primary/10 font-mono text-xs text-primary">
          {number}
        </span>
        <Icon className="size-4 text-primary" aria-hidden />
        <h2 className="font-display text-sm font-semibold text-foreground">
          {title}
        </h2>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
    </li>
  );
}

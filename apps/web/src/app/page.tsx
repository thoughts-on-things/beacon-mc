import { Suspense, cache } from "react";
import { and, count, gte } from "drizzle-orm";
import Link from "next/link";
import { AlertTriangle, ArrowRight } from "lucide-react";

import { getActiveLoadoutId, getLoadout } from "@beacon/shared/loadouts-service";
import { activityEvents } from "@beacon/shared/db";
import { notRecipeAdvancement } from "@beacon/shared/activity-service";
import { getManagedEnv } from "@beacon/shared/managed-env-service";
import { resolveActiveWorldName } from "@beacon/shared/worlds-service";
import { requireApprovedUser } from "@/lib/auth-guards";
import { db } from "@/db/client";
import { getServerInfo } from "@/lib/server-info";
import { getRequestOrigin } from "@/lib/request-origin";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { activeClientPackSummary, activeLaunchSummary } from "@/lib/client-pack";
import { getVantageWorld, getVantageWorldForStatus } from "@/lib/vantage";
import { rpc } from "@/lib/rpc";
import { getMinecraftStatus as fetchMinecraftStatus } from "@/lib/server-status";
import { getServerPresence } from "@/lib/presence";
import { getWorldPulse } from "@/lib/server-pulse";
import { getRecentActivity } from "@/lib/activity";
import { launcherDownloadHref } from "@/lib/launcher-download";
import { AppChrome } from "@/components/app-chrome";
import { HomeMapWindow, type HomeVantage } from "@/components/home-map";
import { HomeLiveBoard, HomeLiveBoardSkeleton, type HomeTodayStats } from "@/components/home-live";
import { PlayCta } from "@/components/play-cta";
import { Button, CopyButton, StatusDot, cn } from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

// The status eyebrow and the live board both read the server ping; one
// request per render serves both.
const getMinecraftStatus = cache(fetchMinecraftStatus);

// Map preview footprint: a 4:3 tile on phones, wider from sm, and on lg it
// stretches to the welcome card's height beside it.
const MAP_WINDOW = "aspect-[4/3] sm:aspect-[16/9] lg:aspect-auto lg:min-h-80";

/**
 * Home is a hub that works without the map. The welcome card and its Play
 * action render straight from local state (no RPC on the critical path), so
 * they paint first and sit above the fold on a phone. Everything that waits
 * on admin-rpc (server status, the map resolve, the live board) streams in
 * behind its own Suspense boundary and never holds the rest of the page.
 */
export default async function HomePage() {
  const me = await requireApprovedUser();
  const info = getServerInfo();
  const beaconOrigin = await getRequestOrigin();
  const joinModel = buildJoinInstructionsModel(me.profile, info);
  const greetingName = me.profile.mcUsername ?? me.session.user.name;
  const isAdmin = me.profile.role === "admin";
  const clientPack = activeClientPackSummary(db);
  const launch = activeLaunchSummary(db, beaconOrigin);
  const activeLoadoutId = getActiveLoadoutId(db);
  const loadout = activeLoadoutId ? getLoadout(db, activeLoadoutId) : null;
  const today = todayCounts();

  // Bedrock members join through Geyser with their own Minecraft app, so the
  // Java launcher, .mrpack and install guide don't apply: the address and
  // Bedrock port are the action.
  const playSlot = me.profile.mcEdition === "bedrock" ? (
    <BedrockJoinSlot host={info.host} port={info.bedrockPort} />
  ) : launch?.launchable ? (
    <PlayCta beaconOrigin={beaconOrigin} loadoutId={launch.loadoutId}
      requiresHandoffToken={launch.requiresLauncherHandoff} installsMods={launch.installsMods}
      packDownloadHref={clientPack?.launchable ? `/i/${encodeURIComponent(clientPack.loadoutId)}/download` : null}
      installGuideHref="/install-guide" launcherDownloadHref={launcherDownloadHref()} size="lg" block />
  ) : clientPack ? (
    <Button asChild size="lg" className="w-full justify-center"><Link href={clientPack.installHref}>Set up to play</Link></Button>
  ) : (
    // No client pack: vanilla join, so the address is the action.
    <div className="flex items-center gap-2 rounded border border-border-strong bg-muted p-1.5 pl-3 shadow-(--shadow-field)">
      <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{info.address}</span>
      <CopyButton value={info.address} label="Copy address" size="md" variant="primary" />
    </div>
  );

  return (
    <AppChrome me={me} active="home" joinModel={joinModel}>
      <div className="space-y-5">
        <section aria-labelledby="home-welcome" className="grid gap-5 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
          <div className="relative flex flex-col rounded-lg border border-border bg-card p-5 shadow-(--shadow-block-md) before:pointer-events-none before:absolute before:inset-0 before:rounded-lg before:shadow-(--shadow-bevel) sm:p-6">
            <Suspense fallback={<StatusEyebrow state="checking" />}>
              <LiveStatusEyebrow />
            </Suspense>
            <h1 id="home-welcome" className="mt-3 font-display text-3xl font-semibold leading-tight sm:text-4xl">
              Welcome back, <span className="break-words text-accent-foreground">{greetingName}</span>.
            </h1>
            <p className="mt-2 text-sm text-text-muted">
              {loadout?.name ?? "Minecraft"}
              {info.version ? <> · <span className="font-mono">{info.version}</span></> : null}
            </p>
            <div className="mt-5 lg:mt-auto lg:pt-6">{playSlot}</div>
            <nav aria-label="Explore" className="mt-3 grid grid-cols-2 gap-2">
              <Button asChild variant="secondary" className="justify-center"><Link href="/today">Today</Link></Button>
              <Button asChild variant="secondary" className="justify-center"><Link href="/leaderboards">Leaderboards</Link></Button>
            </nav>
            {me.profile.mcUsername ? null : <SetUsernameNudge />}
          </div>
          <Suspense fallback={<HomeMapWindow vantage={null} isAdmin={isAdmin} pending className={MAP_WINDOW} />}>
            <HomeMapSection userId={me.session.user.id} isAdmin={isAdmin} />
          </Suspense>
        </section>

        <Suspense fallback={<HomeLiveBoardSkeleton />}>
          <HomeLiveSection today={today} />
        </Suspense>
      </div>
    </AppChrome>
  );
}

function BedrockJoinSlot({ host, port }: { host: string; port: number }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 rounded border border-border-strong bg-muted p-1.5 pl-3 shadow-(--shadow-field)">
        <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{host}</span>
        <CopyButton value={host} label="Copy address" size="md" variant="primary" />
      </div>
      <p className="text-xs text-text-muted">
        In Minecraft (Bedrock), open Play → Servers → Add Server and use port{" "}
        <span className="font-mono text-foreground">{port}</span>.
      </p>
    </div>
  );
}

// Today's tallies straight from the activity log since UTC midnight. The
// daily recap row only exists after the 00:05 UTC job compiles yesterday, so
// it can't back a "today" readout while people are playing.
function todayCounts(): HomeTodayStats {
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  const rows = db
    .select({ kind: activityEvents.kind, n: count() })
    .from(activityEvents)
    .where(and(gte(activityEvents.ts, midnight), notRecipeAdvancement()))
    .groupBy(activityEvents.kind)
    .all();
  const tally = (kind: string) => rows.find((r) => r.kind === kind)?.n ?? 0;
  return { sessions: tally("join"), advancements: tally("advancement"), deaths: tally("death") };
}

async function LiveStatusEyebrow() {
  const status = await getMinecraftStatus();
  return <StatusEyebrow state={status.status === "online" ? "online" : "offline"} />;
}

function StatusEyebrow({ state }: { state: "checking" | "online" | "offline" }) {
  const label = state === "checking" ? "Checking server" : state === "online" ? "Server online" : "Server offline";
  return (
    <p className={cn(
      "inline-flex w-fit items-center gap-2 rounded-block border px-2.5 py-1 font-pixel text-2xs uppercase tracking-[0.14em]",
      state === "online" ? "border-primary/40 bg-primary/10 text-accent-foreground" : "border-border-strong bg-muted/40 text-text-muted",
    )}>
      <StatusDot tone={state === "online" ? "online" : state === "offline" ? "offline" : "neutral"} pulse={state === "online"} />
      {label}
    </p>
  );
}

async function HomeMapSection({ userId, isAdmin }: { userId: string; isAdmin: boolean }) {
  const world = await resolveHomeVantage(userId);
  const vantage: HomeVantage | null = world
    ? { manifestUrl: world.manifestUrl, rendered: world.rendered, live: world.live }
    : null;
  return <HomeMapWindow vantage={vantage} isAdmin={isAdmin} className={MAP_WINDOW} />;
}

async function HomeLiveSection({ today }: { today: HomeTodayStats | null }) {
  const [status, pulse, presence] = await Promise.all([
    getMinecraftStatus(), getWorldPulse(), getServerPresence(),
  ]);
  return <HomeLiveBoard initial={{ presence, pulse, activity: getRecentActivity() }}
    maxPlayers={status.status === "online" ? (status.players.max ?? null) : null} today={today} />;
}

// The preview follows the renderer's serving mode: a live sidecar streams
// through the /map-app/live proxy, scheduled renders read the batch output.
// When admin-rpc is unreachable the batch resolver still lights the preview
// from whatever tiles are on the shared volume.
async function resolveHomeVantage(userId: string) {
  try {
    const status = await rpc.call(
      "map.status",
      {},
      { userId, requestId: crypto.randomUUID() },
    );
    const world = getVantageWorldForStatus(status);
    if (world || status.mapIds.length > 0) return world;
  } catch {
    // Fall through to the volume-backed resolver.
  }
  return getVantageWorld(resolveActiveWorldName(getManagedEnv(db)));
}

function SetUsernameNudge() {
  return (
    <div role="status" className="mt-4 flex items-start gap-3 rounded-block border border-warning/45 bg-warning/10 p-3">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0">
        <p className="text-sm font-semibold text-foreground">Link your Minecraft account</p>
        <p className="mt-0.5 text-xs text-text-muted">Sign in with Minecraft to finish setting up.</p>
        <Link href="/players/setup" className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-warning underline-offset-4 hover:underline">
          Finish setup <ArrowRight aria-hidden className="size-3" />
        </Link>
      </div>
    </div>
  );
}

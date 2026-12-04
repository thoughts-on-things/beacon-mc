"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { ArrowUpRight, Globe2, Settings2 } from "lucide-react";

import type {
  BeaconLookupResponse,
  PublicAtlasNode,
  PublicGlobeBeacon,
} from "@thoughts-on-things/beacon-protocol/directory";
import {
  LiveEarth,
  type GlobeBeacon,
  type GlobeNode,
  type LiveEarthHandle,
} from "@thoughts-on-things/beacon-ui/globe";
import { BeaconMark, Button, cn } from "@thoughts-on-things/beacon-ui";

interface NetworkAtlasCardProps {
  /** The Atlas's own record of this beacon: name, locations, slug. */
  lookup: BeaconLookupResponse;
  /** The Atlas origin to link "View on Atlas" against. */
  atlasOrigin: string | null;
  /** Peers from the public directory; null when no Atlas is configured. */
  directoryBeacons: PublicGlobeBeacon[] | null;
  /** Live Atlas nodes rendered as satellites. Null/empty = none. */
  nodes: PublicAtlasNode[] | null;
  /** Live players on this server right now. */
  onlineHere: number;
  /** When true, expose the secondary "Manage" link. */
  isAdmin: boolean;
}

const CARD_PANEL =
  "rounded-block border border-border-strong bg-card/90 shadow-(--shadow-block-sm)";

/**
 * Compact Atlas module for the home dashboard. It keeps the live Earth as a
 * side-car status surface instead of letting the directory view lead the page.
 */
export function NetworkAtlasCard({
  lookup,
  atlasOrigin,
  directoryBeacons,
  nodes,
  onlineHere,
  isAdmin,
}: NetworkAtlasCardProps) {
  const earthRef = useRef<LiveEarthHandle>(null);

  const myBeacon: GlobeBeacon = {
    id: lookup.slug,
    name: lookup.name,
    serverLocation: lookup.serverLocation,
    communityLocation: lookup.communityLocation,
    vibe: "",
    online: onlineHere,
    cap: 0,
    isOnline: true,
    lat: lookup.lat,
    lon: lookup.lon,
  };

  const peers = (directoryBeacons ?? []).filter((b) => b.id !== myBeacon.id);
  const beaconCount = peers.length + 1;
  const networkOnline =
    peers.reduce((sum, b) => sum + b.online, 0) + onlineHere;
  const regionCount = new Set([
    myBeacon.communityLocation.region,
    ...peers.map((p) => p.communityLocation.region),
  ]).size;

  const beacons: GlobeBeacon[] = [
    ...peers.map(
      (b): GlobeBeacon => ({
        id: b.id,
        name: b.name,
        serverLocation: b.serverLocation,
        communityLocation: b.communityLocation,
        vibe: b.vibe,
        online: b.online,
        cap: b.cap,
        isOnline: b.isOnline,
        lat: b.lat,
        lon: b.lon,
        ...(b.lastIngestNode ? { lastIngestNode: b.lastIngestNode } : {}),
      }),
    ),
    myBeacon,
  ];

  const globeNodes: GlobeNode[] = (nodes ?? []).map((n) => ({
    code: n.code,
    locality: n.locality,
    lat: n.lat,
    lon: n.lon,
  }));

  useEffect(() => {
    earthRef.current?.cameraEaseTo(lookup.lat, lookup.lon, 900);
  }, [lookup.lat, lookup.lon]);

  const atlasHostLabel = atlasOrigin ? new URL(atlasOrigin).host : null;
  const profileUrl = atlasOrigin
    ? `${atlasOrigin}/b/${encodeURIComponent(lookup.slug)}`
    : null;

  return (
    <section
      aria-label="Atlas network"
      className={cn(
        "relative aspect-[6/7] overflow-hidden rounded-block border border-border-strong bg-card shadow-(--shadow-block-md)",
        "before:pointer-events-none before:absolute before:inset-0 before:z-30 before:rounded-block before:shadow-(--shadow-bevel)",
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_36%,var(--color-primary),transparent_68%)] opacity-15"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-10 [background-image:radial-gradient(var(--color-border-strong)_1px,transparent_1px)] [background-size:24px_24px]"
      />

      <div className="absolute inset-0 flex items-center justify-center pb-24">
        <div className="relative aspect-square h-5/6 max-h-full max-w-full">
          <LiveEarth
            ref={earthRef}
            beacons={beacons}
            nodes={globeNodes}
            highlightId={myBeacon.id}
            spin={false}
            showHud={false}
            background="transparent"
          />
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex items-start justify-between gap-2">
        <div
          className={cn(
            "pointer-events-auto inline-flex min-w-0 items-center gap-2 px-2.5 py-1.5",
            CARD_PANEL,
          )}
        >
          <Globe2 aria-hidden className="size-3.5 shrink-0 text-primary" />
          <span className="font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-foreground">
            Atlas
          </span>
        </div>
        {atlasOrigin && atlasHostLabel ? (
          <a
            href={atlasOrigin}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "pointer-events-auto inline-flex min-w-0 shrink items-center gap-1.5 px-2.5 py-1.5",
              "font-mono text-2xs uppercase tracking-[0.10em] text-text-faint transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              CARD_PANEL,
            )}
          >
            <span className="max-w-32 truncate">{atlasHostLabel}</span>
            <ArrowUpRight aria-hidden className="size-3 shrink-0" />
          </a>
        ) : null}
      </div>

      <div
        className={cn(
          "absolute inset-x-3 bottom-3 z-10 flex flex-col gap-2.5 p-2.5",
          CARD_PANEL,
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <BeaconMark
            size={32}
            className="shrink-0 [filter:drop-shadow(0_0_8px_var(--color-primary))]"
          />
          <div className="min-w-0">
            <div className="font-pixel text-2xs uppercase tracking-[0.18em] text-primary">
              Network listing
            </div>
            <h2 className="truncate font-display text-sm font-semibold text-foreground">
              {lookup.name}
            </h2>
          </div>
        </div>

        <dl className="grid grid-cols-3 gap-2">
          <AtlasStat label="Beacons" value={beaconCount.toString()} />
          <AtlasStat
            label="Online"
            value={networkOnline.toString()}
            accent={networkOnline > 0}
          />
          <AtlasStat label="Regions" value={regionCount.toString()} />
        </dl>

        <div className="flex flex-wrap gap-2">
          {profileUrl ? (
            <Button asChild size="sm" className="min-w-0 flex-1 px-2.5">
              <a href={profileUrl} target="_blank" rel="noopener noreferrer">
                View
                <ArrowUpRight aria-hidden />
              </a>
            </Button>
          ) : null}
          {isAdmin ? (
            <Button
              asChild
              size="sm"
              variant="outline"
              className="min-w-0 flex-1 px-2.5"
            >
              <Link href="/admin/atlas">
                <Settings2 aria-hidden />
                Manage
              </Link>
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function AtlasStat({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-block border border-border-strong bg-secondary/35 px-2 py-1.5 shadow-(--shadow-bevel)">
      <dt className="truncate font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
        {label}
      </dt>
      <dd
        className={cn(
          "mt-1 font-display text-lg leading-none tabular-nums",
          accent ? "text-primary" : "text-foreground",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

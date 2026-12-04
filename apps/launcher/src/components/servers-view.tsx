import { Fragment, useMemo, useState } from "react";

import type { PublicAtlasNode, PublicGlobeBeacon } from "@thoughts-on-things/beacon-protocol/directory";

import { REGION_LABELS } from "../lib/directory-filter";
import { formatBytes } from "../lib/format";
import { findInstalledMatch } from "../lib/installed";
import type { InstalledServer } from "../lib/library";
import { labelLoader, serverGlyph, serverHost, serverTone } from "../lib/server-visual";
import { isTauri } from "../lib/tauri";
import { useInstanceSizes } from "../lib/use-instance-sizes";
import { usePackUpdates } from "../lib/use-pack-updates";
import { GlobeHero } from "./globe-hero";
import { Icon } from "./icons";
import { Srv } from "./shared";

/** The "pack changed since you installed" chip shown on a card. */
function UpdateChip() {
  return (
    <span className="chip update" title="The server's loadout changed. Play to update.">
      <Icon.download width={11} height={11} /> Update
    </span>
  );
}

/** The on-disk cache state for an installed server. `undefined` size = still
 *  resolving; `0` = recorded but not downloaded; `> 0` = installed on disk. */
function CacheState({ bytes }: { bytes: number | undefined }) {
  if (bytes === undefined) {
    return <span className="cache-state is-pending tnum">Checking…</span>;
  }
  if (bytes <= 0) {
    return (
      <span className="cache-state is-cold">
        <Icon.download width={12} height={12} /> Not installed
      </span>
    );
  }
  return (
    <span className="cache-state is-ready tnum" title="This loadout is installed on this device">
      <Icon.check width={12} height={12} /> Installed · {formatBytes(bytes)}
    </span>
  );
}

/** Substring match over the fields a server card surfaces. */
function matchesEntry(entry: InstalledServer, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [entry.name, entry.loader, entry.mcVersion, serverHost(entry.beaconOrigin)]
    .join(" ")
    .toLowerCase()
    .includes(needle);
}

/** A server icon tinted to match its live globe pin when listed (so the card and
 *  the map read as the same server), else a stable derived tone. */
function iconTone(
  entry: InstalledServer,
  match: PublicGlobeBeacon | null,
): [string, string] {
  if (match)
    return [match.color, `color-mix(in oklab, ${match.color} 52%, var(--bg-field))`];
  return serverTone(entry.loadoutId);
}

/** One installed-server card. Leads with the server, shows the loadout it runs,
 *  where it is, whether it's installed, and when it was last played. Clicking
 *  the card opens the detail screen; the Play button launches directly. */
function ServerCard({
  entry,
  match,
  bytes,
  hasUpdate,
  onPlay,
  onOpen,
}: {
  entry: InstalledServer;
  match: PublicGlobeBeacon | null;
  bytes: number | undefined;
  hasUpdate: boolean;
  onPlay: (entry: InstalledServer) => void;
  onOpen: (entry: InstalledServer) => void;
}) {
  // The footer facts, joined with dots — live players (when listed), install
  // state (native), and when it was last played.
  const facts: React.ReactNode[] = [];
  if (match) {
    facts.push(
      <span className="online" key="online">
        <span className={"dot" + (match.isOnline === false ? "" : " on")} />
        {match.online}/{match.cap}
      </span>,
    );
  }
  if (isTauri()) facts.push(<CacheState bytes={bytes} key="cache" />);
  facts.push(
    <span className="muted sub" key="played">
      Played {relativeTime(entry.lastPlayedAt)}
    </span>,
  );

  return (
    <div
      className="lib-card is-clickable"
      role="button"
      tabIndex={0}
      onClick={() => onOpen(entry)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(entry);
        }
      }}
    >
      <Srv mono={serverGlyph(entry.name)} tone={iconTone(entry, match)} />
      <div className="lc-main">
        <div className="lc-name">
          <span className="lc-name-text">{entry.name}</span>
          {hasUpdate ? <UpdateChip /> : null}
        </div>
        <div className="lc-host tele" title={entry.beaconOrigin}>
          {serverHost(entry.beaconOrigin)}
        </div>
        <div className="lc-tags">
          {entry.loader ? <span className="chip loader">{labelLoader(entry.loader)}</span> : null}
          {entry.mcVersion ? <span className="chip ver">{entry.mcVersion}</span> : null}
          {match ? (
            <span className="chip">{REGION_LABELS[match.serverLocation.region]}</span>
          ) : null}
        </div>
        <div className="lc-foot">
          {facts.map((fact, i) => (
            <Fragment key={i}>
              {i > 0 ? (
                <span className="lc-dot" aria-hidden>
                  ·
                </span>
              ) : null}
              {fact}
            </Fragment>
          ))}
        </div>
      </div>
      <button
        className="btn btn-primary lc-play"
        title="Play"
        aria-label={`Play ${entry.name}`}
        onClick={(e) => {
          e.stopPropagation();
          onPlay(entry);
        }}
      >
        <Icon.play />
      </button>
    </div>
  );
}

/**
 * Servers — the player's home: the servers they play. Each card is one server on
 * one loadout, showing the loadout, where it is, whether it's installed, and
 * when it was last played. Install state + storage live here and on the detail
 * screen, not on a separate "Downloads" tab.
 */
export function ServersView({
  beacons,
  nodes,
  library,
  onPlay,
  onOpenServer,
  onBrowse,
}: {
  beacons: PublicGlobeBeacon[];
  nodes: PublicAtlasNode[];
  /** Installed servers, most-recently-played first. */
  library: InstalledServer[];
  /** Launch (re-launch) an installed server from its stored play target. */
  onPlay: (entry: InstalledServer) => void;
  /** Open the detail screen for an installed server. */
  onOpenServer: (entry: InstalledServer) => void;
  /** Jump to Browse (the hero's empty-state CTA). */
  onBrowse: () => void;
}) {
  const [query, setQuery] = useState("");
  const updates = usePackUpdates(library);
  const sizes = useInstanceSizes(library);
  const filtered = useMemo(
    () => library.filter((e) => matchesEntry(e, query)),
    [library, query],
  );
  const searching = query.trim().length > 0;
  const recent = library[0] ?? null;
  const totalBytes = Object.values(sizes).reduce((sum, n) => sum + n, 0);

  return (
    <div className="lw-content">
      <div className="content-scroll">
        <div className="page-head">
          <div>
            <h1>Servers</h1>
          </div>
          <div className="tb-spacer" />
          {totalBytes > 0 ? (
            <span className="muted tnum page-head-stat">{formatBytes(totalBytes)} on disk</span>
          ) : null}
          <div className="field">
            <Icon.search />
            <input
              placeholder="Search your servers"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <GlobeHero
          beacons={beacons}
          nodes={nodes}
          recent={recent}
          onPlay={onPlay}
          onBrowse={onBrowse}
        />

        <div className="grid-label">
          <h3>Your servers</h3>
          <span>
            {searching
              ? `${filtered.length} of ${library.length}`
              : `${library.length} ${library.length === 1 ? "server" : "servers"}`}
          </span>
        </div>
        {library.length === 0 ? (
          <div className="lib-empty muted">
            No servers yet. Browse the directory or open a server&apos;s Play link
            to set one up.
            <div style={{ marginTop: 14 }}>
              <button className="btn btn-primary" onClick={onBrowse}>
                <Icon.compass width={15} height={15} /> Browse servers
              </button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="lib-empty muted">No servers match “{query.trim()}”.</div>
        ) : null}
        <div className="lib-grid">
          {filtered.map((entry) => (
            <ServerCard
              key={entry.loadoutId}
              entry={entry}
              match={findInstalledMatch(entry, beacons)}
              bytes={sizes[entry.loadoutId]}
              hasUpdate={updates.get(entry.loadoutId) === "update-available"}
              onPlay={onPlay}
              onOpen={onOpenServer}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Compact "time since" for a launch timestamp. */
function relativeTime(epochMs: number, now: number = Date.now()): string {
  if (!epochMs) return "never";
  const secs = Math.max(0, Math.round((now - epochMs) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? "day" : "days"} ago`;
  const weeks = Math.round(days / 7);
  return `${weeks} ${weeks === 1 ? "week" : "weeks"} ago`;
}

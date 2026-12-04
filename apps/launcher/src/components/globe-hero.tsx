import type { PublicAtlasNode, PublicGlobeBeacon } from "@thoughts-on-things/beacon-protocol/directory";

import { beaconProfileUrl } from "../lib/atlas";
import { REGION_LABELS } from "../lib/directory-filter";
import { openExternalUrl } from "../lib/external";
import { findInstalledMatch } from "../lib/installed";
import type { InstalledServer } from "../lib/library";
import { labelLoader, serverHost } from "../lib/server-visual";
import { BeaconGlobe } from "./beacon-globe";
import { Icon } from "./icons";

/**
 * The Library's signature moment: the shared Beacon `<LiveEarth>` globe inside a
 * cinematic banner, focused on the player's most-recently-played server.
 *
 * The "Continue playing" headline reads from the installed-servers library
 * (`recent`); the surrounding pins are the live Atlas directory. When that server
 * is publicly listed, its directory pin is highlighted and its LIVE facts (player
 * count, placement, ingest) render from the match — and are simply absent when it
 * isn't listed (a private beacon shows just its loader/version). With nothing
 * installed yet, the hero invites the player to Browse.
 */
export function GlobeHero({
  beacons,
  nodes,
  recent,
  onPlay,
  onBrowse,
}: {
  beacons: PublicGlobeBeacon[];
  nodes: PublicAtlasNode[];
  /** The most-recently-played installed server, or null when none. */
  recent: InstalledServer | null;
  onPlay: (entry: InstalledServer) => void;
  onBrowse: () => void;
}) {
  const match = recent ? findInstalledMatch(recent, beacons) : null;

  return (
    <div className="globe-hero">
      <div className="gh-grid" />
      <div className="gh-scan" />
      <span className="gh-corner tl" />
      <span className="gh-corner tr" />
      <div className="gh-globe">
        <BeaconGlobe
          highlightId={match?.id}
          height={340}
          beacons={beacons}
          nodes={nodes}
        />
      </div>

      {recent ? (
        <div className="gh-content">
          <div className="gh-eyebrow">
            <i />
            Continue playing
          </div>
          <h2 className="gh-name">{recent.name}</h2>
          <div className="gh-host tele" title={recent.beaconOrigin}>
            <Icon.compass width={12} height={12} />
            {serverHost(recent.beaconOrigin)}
          </div>
          <p className="gh-tagline">
            {recent.summary ?? `${labelLoader(recent.loader)} ${recent.mcVersion}`.trim()}
          </p>
          <div className="gh-meta">
            {match ? (
              <span className="gh-live">
                <span className={"dot" + (match.isOnline === false ? "" : " on")} />
                {match.online} / {match.cap} online
              </span>
            ) : null}
            <span className="gh-pill">
              {labelLoader(recent.loader)} {recent.mcVersion}
            </span>
            {match ? (
              <span className="gh-pill">{REGION_LABELS[match.serverLocation.region]}</span>
            ) : null}
          </div>
          <div className="gh-actions">
            <button className="btn btn-primary lg" onClick={() => onPlay(recent)}>
              <Icon.play width={16} height={16} /> Play
            </button>
            <button
              className="btn lg"
              onClick={() =>
                void openExternalUrl(
                  match ? beaconProfileUrl(match.id) : recent.beaconOrigin,
                )
              }
            >
              Server page
            </button>
          </div>
        </div>
      ) : (
        <div className="gh-content">
          <div className="gh-eyebrow">
            <i />
            Your library
          </div>
          <h2 className="gh-name">No servers yet</h2>
          <p className="gh-tagline">
            Browse the Beacon directory or open a server&apos;s Play link to install
            your first world.
          </p>
          <div className="gh-actions">
            <button className="btn btn-primary lg" onClick={onBrowse}>
              <Icon.compass width={16} height={16} /> Browse servers
            </button>
          </div>
        </div>
      )}

    </div>
  );
}

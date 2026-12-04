import { useEffect, useMemo, useRef, useState } from "react";

import type { PublicAtlasNode, PublicGlobeBeacon } from "@thoughts-on-things/beacon-protocol/directory";
import type { LiveEarthHandle } from "@thoughts-on-things/beacon-ui/globe";

import { beaconProfileUrl } from "../lib/atlas";
import {
  availableRegions,
  EMPTY_FILTERS,
  filterBeacons,
  REGION_LABELS,
  SIZE_FILTERS,
  SORT_OPTIONS,
  sortBeacons,
  type DirectoryFilters,
  type SortKey,
} from "../lib/directory-filter";
import { openExternalUrl } from "../lib/external";
import { findInstalledEntry } from "../lib/installed";
import {
  directoryVanillaManifest,
  directoryVanillaLoadoutId,
  directoryVanillaPlayTarget,
  registerLocalManifest,
} from "../lib/local-manifest";
import type { InstalledServer } from "../lib/library";
import {
  classifyActivePlayTarget,
  fetchActivePlayTarget,
  type PlayTargetAvailability,
} from "../lib/play-target";
import type { DirectorySource } from "../lib/use-directory";
import { BeaconGlobe } from "./beacon-globe";
import { Icon } from "./icons";

/**
 * Browse servers — a full live globe over the Atlas directory with a native
 * master/detail list beside it. Selecting a pin or row eases the camera and
 * opens a detail panel that resolves the beacon's play target (its own
 * `/api/play`) so Play launches straight from Browse; a server with no
 * launchable loadout degrades honestly to its web page.
 */
export function BrowseView({
  beacons,
  nodes,
  source,
  onRetry,
  library,
  onPlay,
}: {
  beacons: PublicGlobeBeacon[];
  nodes: PublicAtlasNode[];
  source: DirectorySource;
  /** Re-attempt the live Atlas fetch (shown when offline). */
  onRetry: () => void;
  /** Installed servers, to flag a beacon the player already has. */
  library: InstalledServer[];
  /** Launch a resolved target (the engine installs first if needed). */
  onPlay: (loadoutId: string, beaconOrigin: string, installed: boolean) => void;
}) {
  const [filters, setFilters] = useState<DirectoryFilters>(EMPTY_FILTERS);
  const [sort, setSort] = useState<SortKey>("online");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const globeRef = useRef<LiveEarthHandle>(null);

  const regions = useMemo(() => availableRegions(beacons), [beacons]);
  const results = useMemo(
    () => sortBeacons(filterBeacons(beacons, filters), sort),
    [beacons, filters, sort],
  );

  // A selection survives a filter change only while it stays in the results;
  // an out-of-results pick simply has no detail panel, no teardown needed.
  const selected = selectedId
    ? (results.find((b) => b.id === selectedId) ?? null)
    : null;

  function select(id: string) {
    setSelectedId(id);
    const b = beacons.find((x) => x.id === id);
    if (b && b.lat != null && b.lon != null) {
      globeRef.current?.cameraEaseTo(b.lat, b.lon);
    }
  }

  // Esc clears the selection (unless typing in the search field).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || !selectedId) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT")) return;
      setSelectedId(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId]);

  const loading = source === "loading";

  return (
    <div className="lw-content">
      <div className="browse">
        <div className="page-head">
          <h1>Browse servers</h1>
          <DirectoryStatus source={source} onRetry={onRetry} />
          <div className="tb-spacer" />
          <div className="field">
            <Icon.search />
            <input
              placeholder="Search servers"
              value={filters.query}
              onChange={(e) =>
                setFilters((f) => ({ ...f, query: e.target.value }))
              }
            />
          </div>
        </div>

        <div className="browse-main">
          <div className="browse-globe">
            <div className="gh-grid" />
            <span className="gh-corner tl" />
            <span className="gh-corner tr" />
            <div className="bg-globe">
              <BeaconGlobe
                ref={globeRef}
                beacons={beacons}
                nodes={nodes}
                highlightId={selected?.id}
                height={520}
                spin={false}
                onSelectBeacon={select}
              />
            </div>
            <div className="bg-hint">
              <span>
                <Icon.compass width={12} height={12} /> Drag to spin
              </span>
              <span className="tnum">
                {results.length} {results.length === 1 ? "server" : "servers"}
              </span>
            </div>
          </div>

          <div className="browse-side">
            {selected ? (
              <BeaconDetail
                beacon={selected}
                nodes={nodes}
                installedEntry={findInstalledEntry(selected, library)}
                onBack={() => setSelectedId(null)}
                onPlay={onPlay}
              />
            ) : (
              <BrowseList
                results={results}
                loading={loading}
                filters={filters}
                regions={regions}
                sort={sort}
                onSort={setSort}
                onFilter={setFilters}
                selectedId={selectedId}
                onSelect={select}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── List + filters ──────────────────────────────────────────────────── */
function BrowseList({
  results,
  loading,
  filters,
  regions,
  sort,
  onSort,
  onFilter,
  selectedId,
  onSelect,
}: {
  results: PublicGlobeBeacon[];
  loading: boolean;
  filters: DirectoryFilters;
  regions: ReturnType<typeof availableRegions>;
  sort: SortKey;
  onSort: (s: SortKey) => void;
  onFilter: React.Dispatch<React.SetStateAction<DirectoryFilters>>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <>
      <div className="browse-controls">
        <select
          className="set-select"
          aria-label="Region"
          value={filters.region}
          onChange={(e) =>
            onFilter((f) => ({
              ...f,
              region: e.target.value as DirectoryFilters["region"],
            }))
          }
        >
          <option value="any">All regions</option>
          {regions.map((r) => (
            <option key={r} value={r}>
              {REGION_LABELS[r]}
            </option>
          ))}
        </select>
        <select
          className="set-select"
          aria-label="Size"
          value={filters.size}
          onChange={(e) =>
            onFilter((f) => ({
              ...f,
              size: e.target.value as DirectoryFilters["size"],
            }))
          }
        >
          {SIZE_FILTERS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <select
          className="set-select"
          aria-label="Sort"
          value={sort}
          onChange={(e) => onSort(e.target.value as SortKey)}
        >
          {SORT_OPTIONS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>

      <div className="browse-list">
        {loading ? (
          <BrowseSkeleton />
        ) : results.length === 0 ? (
          <div className="browse-empty">
            <p>No servers match.</p>
            <span className="muted">
              No beacons are listed on the Atlas yet, or your search is too
              narrow.
            </span>
          </div>
        ) : (
          results.map((b) => (
            <button
              key={b.id}
              className={"browse-row" + (b.id === selectedId ? " on" : "")}
              onClick={() => onSelect(b.id)}
            >
              <span
                className="bdot"
                style={{ background: b.color }}
                aria-hidden
              />
              <span className="br-main">
                <span className="br-name">{b.name}</span>
                <span className="br-sub muted">{b.vibe}</span>
              </span>
              <span className="online">
                <span className={"dot" + (b.isOnline === false ? "" : " on")} />
                {b.online}/{b.cap}
              </span>
            </button>
          ))
        )}
      </div>
    </>
  );
}

/* ── Directory connection status (header) ────────────────────────────── */
function DirectoryStatus({
  source,
  onRetry,
}: {
  source: DirectorySource;
  onRetry: () => void;
}) {
  if (source === "loading") {
    return (
      <span className="dir-status">
        <Icon.spinner className="spin" width={13} height={13} />
        Connecting to Atlas…
      </span>
    );
  }
  if (source === "offline") {
    return (
      <span className="dir-status offline" title="Atlas is unreachable">
        Directory offline
        <button className="dir-retry" onClick={onRetry}>
          <Icon.refresh width={12} height={12} /> Retry
        </button>
      </span>
    );
  }
  return null;
}

/* ── List loading skeleton ───────────────────────────────────────────── */
function BrowseSkeleton() {
  return (
    <div className="browse-skel" aria-hidden>
      {Array.from({ length: 7 }, (_, i) => (
        <div className="skel-row" key={i}>
          <span className="skel-dot" />
          <span className="skel-line" />
          <span className="skel-pill" />
        </div>
      ))}
    </div>
  );
}

/* ── Selected-beacon detail ──────────────────────────────────────────── */

/** The single primary action Browse offers for a selected server:
 *   - `installed`: the player already has it → Play (re-launch the stored target).
 *   - `resolving`: still checking the beacon's `/api/play`.
 *   - `play`: not installed, but a one-click loadout resolved → Install & Play.
 *   - `web`: nothing launchable (or unreachable) → open the server page.
 *  Installed is decided up front and short-circuits the resolution, so a server
 *  you already have always offers Play — regardless of its live `/api/play`. */
type PlayState =
  | { status: "installed" }
  | { status: "resolving" }
  | PlayTargetAvailability;
type WebOnlyReason = Extract<PlayTargetAvailability, { status: "web" }>["reason"];

function BeaconDetail({
  beacon,
  nodes,
  installedEntry,
  onBack,
  onPlay,
}: {
  beacon: PublicGlobeBeacon;
  nodes: PublicAtlasNode[];
  /** The player's installed record for this server, or null if not installed. */
  installedEntry: InstalledServer | null;
  onBack: () => void;
  onPlay: (loadoutId: string, beaconOrigin: string, installed: boolean) => void;
}) {
  const loc = beacon.serverLocation;
  const place = [loc.locality, loc.countryCode].filter(Boolean).join(", ");
  const node = beacon.lastIngestNode
    ? (nodes.find((n) => n.code === beacon.lastIngestNode) ?? null)
    : null;
  const profileUrl = beaconProfileUrl(beacon.id);

  // An installed server can always be re-launched from its stored target, so
  // skip the `/api/play` round-trip entirely. Only a NOT-yet-installed server
  // needs resolving to know whether it offers a one-click install.
  const [play, setPlay] = useState<PlayState>(
    installedEntry ? { status: "installed" } : { status: "resolving" },
  );
  useEffect(() => {
    if (installedEntry) {
      setPlay({ status: "installed" });
      return;
    }
    const controller = new AbortController();
    setPlay({ status: "resolving" });
    fetchActivePlayTarget(beacon.publicUrl, controller.signal).then((target) => {
      if (controller.signal.aborted) return;
      const availability = classifyActivePlayTarget(target);
      if (availability.status === "play") {
        setPlay(availability);
        return;
      }
      const fallback = directoryVanillaPlayTarget(beacon, target);
      setPlay(fallback ? { status: "play", target: fallback } : availability);
    });
    return () => controller.abort();
  }, [beacon, installedEntry]);

  return (
    <div className="browse-detail">
      <button className="btn sm btn-ghost browse-back" onClick={onBack}>
        ‹ All servers
      </button>
      <h2 className="bd-name">{beacon.name}</h2>
      <p className="bd-vibe">{beacon.vibe}</p>
      <div className="bd-meta">
        <span className="online">
          <span className={"dot" + (beacon.isOnline === false ? "" : " on")} />
          {beacon.online} / {beacon.cap} online
        </span>
        {beacon.joinPolicy === "open" ? (
          <span className="chip accent">Open access</span>
        ) : null}
        {place ? <span className="chip">{place}</span> : null}
        <span className="chip">{REGION_LABELS[loc.region]}</span>
        {installedEntry ? (
          <span className="chip accent">
            <Icon.check width={12} height={12} /> Installed
          </span>
        ) : null}
      </div>
      {node ? (
        <div className="bd-tele tele">
          INGEST · <b>{node.code.toUpperCase()}</b> {node.locality}
        </div>
      ) : null}
      <div className="bd-actions">
        {play.status === "installed" ? (
          <button
            className="btn btn-primary lg"
            onClick={() =>
              onPlay(installedEntry!.loadoutId, installedEntry!.beaconOrigin, true)
            }
          >
            <Icon.play width={15} height={15} /> Play
          </button>
        ) : play.status === "resolving" ? (
          <button className="btn btn-primary lg" disabled title="Checking for a Beacon loadout…">
            <Icon.spinner className="spin" width={15} height={15} /> Play
          </button>
        ) : play.status === "play" ? (
          <button
            className="btn btn-primary lg"
            onClick={() => {
              const origin = beacon.publicUrl;
              if (!origin) return;
              if (play.target.loadoutId === directoryVanillaLoadoutId(beacon)) {
                const manifest = directoryVanillaManifest(beacon, play.target);
                if (!manifest) return;
                registerLocalManifest(
                  { beaconOrigin: origin, loadoutId: play.target.loadoutId },
                  manifest,
                );
              }
              onPlay(play.target.loadoutId, origin, false);
            }}
            disabled={!beacon.publicUrl}
          >
            <Icon.download width={15} height={15} /> Install &amp; Play
          </button>
        ) : null}
        <button
          className={"btn lg" + (play.status === "web" ? " btn-primary" : "")}
          onClick={() => void openExternalUrl(profileUrl)}
          title={play.status === "web" ? webOnlyTitle(play.reason) : undefined}
        >
          <Icon.external width={15} height={15} /> Server page
        </button>
      </div>
      {/* A short helper line only where the action isn't self-evident. An
          installed server (just "Play") needs none. */}
      {play.status === "play" ? (
        <div className="bd-note ok">
          <Icon.check width={14} height={14} />
          <span>
            {play.target.loader === "vanilla"
              ? "Beacon installs Minecraft and prefills this server."
              : "Beacon syncs this server's loadout before joining."}
          </span>
        </div>
      ) : null}
      {play.status === "web" ? (
        <div className="bd-note warn">
          <Icon.info width={14} height={14} />
          <span>{webOnlyNote(play.reason)}</span>
        </div>
      ) : null}
    </div>
  );
}

function webOnlyTitle(reason: WebOnlyReason): string {
  if (reason === "unsupported") {
    return "This server's loadout is not launchable yet";
  }
  return "This server has no one-click Beacon loadout";
}

function webOnlyNote(reason: WebOnlyReason): string {
  if (reason === "unsupported") {
    return "Not one-click yet in the launcher — open the server page to join.";
  }
  return "No one-click loadout — open the server page to join.";
}

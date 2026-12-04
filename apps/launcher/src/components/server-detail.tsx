import { useEffect, useMemo, useState } from "react";

import type { PublicAtlasNode, PublicGlobeBeacon } from "@thoughts-on-things/beacon-protocol/directory";
import {
  clientModKey,
  isClientPackLoader,
  type ClientModEntry,
  type LaunchManifest,
} from "@beacon/shared/client-pack";

import { beaconProfileUrl } from "../lib/atlas";
import { REGION_LABELS } from "../lib/directory-filter";
import { errorMessage } from "../lib/errors";
import { openExternalUrl } from "../lib/external";
import { formatBytes } from "../lib/format";
import { findInstalledMatch } from "../lib/installed";
import {
  clearInstanceCache,
  instanceSizeBytes,
  openInstanceDir,
  uninstallServer,
} from "../lib/instances";
import {
  setServerDisabledMods,
  setServerExtraMods,
  setServerModVersionOverride,
  type InstalledServer,
} from "../lib/library";
import { fetchLoadoutManifest } from "../lib/loadout";
import { packSyncState } from "../lib/pack-sync";
import { useSettings } from "../lib/settings";
import { useModCompatibility } from "../lib/use-mod-compatibility";
import { labelLoader, serverGlyph, serverHost, serverTone } from "../lib/server-visual";
import { isTauri } from "../lib/tauri";
import { Icon } from "./icons";
import { ModList } from "./mod-list";
import { ModSearch } from "./mod-search";
import { Srv } from "./shared";

/**
 * The full-page server detail — a real screen (pushed from a server card),
 * roomier than the old drawer. Leads with the server's identity + live status +
 * primary actions, a stat row, then the loadout it runs (with a version + mod
 * count + a check-for-updates action and per-mod toggles), the player's own
 * add-ons, and management actions (open folder, reinstall/repair, uninstall).
 */
export function ServerDetailView({
  entry,
  beacons,
  nodes,
  onBack,
  onPlay,
  onUninstalled,
}: {
  entry: InstalledServer;
  beacons: PublicGlobeBeacon[];
  nodes: PublicAtlasNode[];
  /** Return to the Servers list. */
  onBack: () => void;
  /** Launch (re-launch) this server. */
  onPlay: (entry: InstalledServer) => void;
  /** Called after a successful uninstall so the host can leave the screen. */
  onUninstalled: () => void;
}) {
  const manifest = useLoadoutManifest(entry);
  const { bytes, reload: reloadSize } = useInstanceSize(entry.loadoutId);
  const pack = manifest.state.status === "ready" ? manifest.state.pack : null;

  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reinstalling, setReinstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const match = findInstalledMatch(entry, beacons);
  const node =
    match?.lastIngestNode != null
      ? (nodes.find((n) => n.code === match.lastIngestNode) ?? null)
      : null;
  const serverPageUrl = match ? beaconProfileUrl(match.id) : entry.beaconOrigin;

  // Esc backs out (unless a destructive confirm or the mod-search is up).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || busy) return;
      if (document.querySelector(".modsearch")) return;
      if (confirming) setConfirming(false);
      else onBack();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirming, busy, onBack]);

  const uninstall = async () => {
    setBusy(true);
    setError(null);
    try {
      await uninstallServer(entry.loadoutId);
      onUninstalled();
    } catch (e) {
      setBusy(false);
      setConfirming(false);
      setError(errorMessage(e, "Couldn't remove this server."));
    }
  };

  // Force a fresh download of the loadout on the next launch (repair a corrupt
  // or stale install). Keeps worlds + settings — only the engine files are
  // cleared. The player then hits Play to re-download.
  const reinstall = async () => {
    const ok = globalThis.confirm(
      `Reinstall ${entry.name}? This re-downloads the client and mods next time you play. Your worlds and settings are kept.`,
    );
    if (!ok) return;
    setReinstalling(true);
    setError(null);
    try {
      await clearInstanceCache(entry.loadoutId);
      reloadSize();
    } catch (e) {
      setError(errorMessage(e, "Couldn't reinstall this server."));
    } finally {
      setReinstalling(false);
    }
  };

  const stats: StatSpec[] = [
    { icon: <Icon.clock />, label: "Last played", value: sinceLabel(entry.lastPlayedAt) },
    { icon: <Icon.people />, label: "Players", value: match ? `${match.online} / ${match.cap}` : "—" },
    ...(isTauri()
      ? [
          {
            icon: <Icon.hdd />,
            label: "On disk",
            value: bytes == null ? "…" : bytes > 0 ? formatBytes(bytes) : "Not installed",
          },
        ]
      : []),
    {
      icon: <Icon.compass />,
      label: "Region",
      value: match ? REGION_LABELS[match.serverLocation.region] : "Private",
    },
    ...(pack?.serverAddress
      ? [{ icon: <Icon.terminal />, label: "Address", value: pack.serverAddress, mono: true }]
      : []),
  ];

  return (
    <div className="lw-content">
      <div className="content-scroll sd-scroll">
        <button className="sd-back" onClick={onBack}>
          <Icon.chevron className="sd-back-chev" width={16} height={16} /> Servers
        </button>

        <div className="sd-hero">
          <Srv
            className="sd-hero-icon"
            mono={serverGlyph(entry.name)}
            tone={serverTone(entry.loadoutId)}
          />
          <div className="sd-hero-main">
            <h1 className="sd-name">{entry.name}</h1>
            <div className="sd-host tele" title={entry.beaconOrigin}>
              {serverHost(entry.beaconOrigin)}
            </div>
            <div className="sd-chips">
              {(pack?.loader ?? entry.loader) ? (
                <span className="chip loader">{labelLoader(pack?.loader ?? entry.loader)}</span>
              ) : null}
              {(pack?.mcVersion ?? entry.mcVersion) ? (
                <span className="chip ver">{pack?.mcVersion ?? entry.mcVersion}</span>
              ) : null}
              {match ? (
                <span className="online sd-online">
                  <span className={"dot" + (match.isOnline === false ? "" : " on")} />
                  {match.online} / {match.cap} online
                </span>
              ) : null}
            </div>
            {entry.summary ? <p className="sd-summary">{entry.summary}</p> : null}
          </div>
          <div className="sd-hero-actions">
            <button className="btn btn-primary lg" onClick={() => onPlay(entry)}>
              <Icon.play width={16} height={16} /> Play
            </button>
            <button className="btn lg" onClick={() => void openExternalUrl(serverPageUrl)}>
              <Icon.external width={15} height={15} /> Server page
            </button>
          </div>
        </div>

        <div className="sd-stats">
          {stats.map((s) => (
            <StatTile key={s.label} {...s} />
          ))}
        </div>

        {node ? (
          <div className="sd-ingest tele">
            INGEST · <b>{node.code.toUpperCase()}</b> {node.locality}
          </div>
        ) : null}

        <div className="sd-sections">
          <LoadoutSection
            entry={entry}
            manifest={manifest.state}
            onRefresh={manifest.retry}
            onUpdate={() => onPlay(entry)}
          />
          <AddonsSection entry={entry} manifest={manifest.state} />
        </div>

        <div className="sd-manage">
          {error ? (
            <div className="sd-error">
              <Icon.info width={14} height={14} /> {error}
            </div>
          ) : null}
          {confirming ? (
            <div className="sd-confirm">
              <p className="sd-confirm-text">
                <b>Remove {entry.name}?</b> This deletes the downloaded files and mods, and any
                settings, worlds, and screenshots for this server. This can&apos;t be undone.
              </p>
              <div className="sd-confirm-actions">
                <button className="btn" onClick={() => setConfirming(false)} disabled={busy}>
                  Cancel
                </button>
                <button className="btn btn-danger" onClick={() => void uninstall()} disabled={busy}>
                  {busy ? (
                    <Icon.spinner className="spin" width={15} height={15} />
                  ) : (
                    <Icon.trash width={15} height={15} />
                  )}
                  {busy ? "Removing…" : "Remove"}
                </button>
              </div>
            </div>
          ) : (
            <div className="sd-manage-actions">
              {isTauri() ? (
                <button
                  className="btn btn-ghost"
                  onClick={() => void reinstall()}
                  disabled={reinstalling}
                  title="Re-download the client and mods (keeps your worlds and settings)"
                >
                  {reinstalling ? (
                    <Icon.spinner className="spin" width={15} height={15} />
                  ) : (
                    <Icon.refresh width={15} height={15} />
                  )}
                  {reinstalling ? "Reinstalling…" : "Reinstall"}
                </button>
              ) : null}
              {isTauri() ? (
                <button
                  className="btn btn-ghost"
                  onClick={() => void openInstanceDir(entry.loadoutId)}
                >
                  <Icon.folder width={15} height={15} /> Open folder
                </button>
              ) : null}
              <button className="btn btn-ghost sd-uninstall" onClick={() => setConfirming(true)}>
                <Icon.trash width={15} height={15} /> Uninstall
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Stat tiles ──────────────────────────────────────────────────────────── */
interface StatSpec {
  icon: React.ReactNode;
  label: string;
  value: string;
  mono?: boolean;
}

function StatTile({ icon, label, value, mono }: StatSpec) {
  return (
    <div className="sd-stat">
      <span className="sd-stat-ico" aria-hidden>
        {icon}
      </span>
      <div className="sd-stat-body">
        <span className="sd-stat-label">{label}</span>
        <span className={"sd-stat-value" + (mono ? " tele" : " tnum")} title={value}>
          {value}
        </span>
      </div>
    </div>
  );
}

/* ── Loadout manifest (async, trust-gated) ───────────────────────────────── */
type ManifestState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; pack: LaunchManifest };

function useLoadoutManifest(entry: InstalledServer): {
  state: ManifestState;
  retry: () => void;
} {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ManifestState>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    fetchLoadoutManifest(
      { beaconOrigin: entry.beaconOrigin, loadoutId: entry.loadoutId },
      controller.signal,
    )
      .then((pack) => setState({ status: "ready", pack }))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: "error",
          message: errorMessage(e, "Couldn't load this loadout."),
        });
      });
    return () => controller.abort();
  }, [entry.beaconOrigin, entry.loadoutId, attempt]);
  return { state, retry: () => setAttempt((n) => n + 1) };
}

/** On-disk size for one instance (native only; null while resolving / off-Tauri).
 *  `reload` re-measures after a reinstall clears the cache. */
function useInstanceSize(loadoutId: string): { bytes: number | null; reload: () => void } {
  const [bytes, setBytes] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    setBytes(null);
    void instanceSizeBytes(loadoutId).then((n) => {
      if (active) setBytes(n);
    });
    return () => {
      active = false;
    };
  }, [loadoutId, attempt]);
  return { bytes, reload: () => setAttempt((n) => n + 1) };
}

/* ── Server pack (operator-curated mods) ─────────────────────────────────── */
function LoadoutSection({
  entry,
  manifest,
  onRefresh,
  onUpdate,
}: {
  entry: InstalledServer;
  manifest: ManifestState;
  /** Re-fetch the manifest to check for a loadout change. */
  onRefresh: () => void;
  /** Apply an available update (play — the engine reconciles on launch). */
  onUpdate: () => void;
}) {
  const { modUpdatePolicy } = useSettings();
  const [disabled, setDisabled] = useState<Set<string>>(
    () => new Set(entry.disabledMods ?? []),
  );
  const toggleMod = (key: string, enabled: boolean) => {
    setDisabled((prev) => {
      const next = new Set(prev);
      if (enabled) next.delete(key);
      else next.add(key);
      setServerDisabledMods(entry.loadoutId, [...next]);
      return next;
    });
  };

  const loading = manifest.status === "loading";
  const pack = manifest.status === "ready" ? manifest.pack : null;
  const compatibility = useModCompatibility({
    pack,
    policy: modUpdatePolicy,
    overrides: entry.modVersionOverrides,
  });
  const count = pack ? pack.mods.length : 0;
  const totalSize = pack ? pack.mods.reduce((sum, m) => sum + m.fileSizeBytes, 0) : 0;
  const hasOptional = Boolean(pack?.mods.some((m) => !m.required));
  const skipped = pack
    ? pack.mods.filter((m) => !m.required && disabled.has(clientModKey(m))).length
    : 0;
  const syncState = pack ? packSyncState(entry.installedHash, pack.hash) : "unknown";
  const loaderLabel = pack
    ? `${labelLoader(pack.loader)}${pack.loaderVersion ? ` ${pack.loaderVersion}` : ""}`.trim()
    : "";
  const compatibilityMap = useMemo(
    () => new Map(
      compatibility.status === "ready"
        ? compatibility.report.results.map((item) => [clientModKey(item.original), item])
        : [],
    ),
    [compatibility],
  );
  const repaired = compatibility.status === "ready"
    ? compatibility.report.results.filter((item) => item.status === "repaired").length
    : 0;
  const updates = compatibility.status === "ready"
    ? compatibility.report.results.filter((item) => item.status === "updated").length
    : 0;
  const blockers = compatibility.status === "ready" ? compatibility.report.blockers.length : 0;
  const dependencies = compatibility.status === "ready"
    ? compatibility.report.dependencies.length
    : 0;

  return (
    <section className="sd-section">
      <div className="sd-section-head">
        <h2>Loadout</h2>
        {skipped > 0 ? <span className="sd-section-note">{skipped} off</span> : null}
        <button
          className="sd-refresh"
          onClick={onRefresh}
          disabled={loading}
          title="Check the beacon for a loadout change"
        >
          {loading ? (
            <Icon.spinner className="spin" width={13} height={13} />
          ) : (
            <Icon.refresh width={13} height={13} />
          )}
          Check for updates
        </button>
      </div>

      {syncState === "update-available" ? (
        <div className="sd-update" role="status">
          <Icon.download width={16} height={16} />
          <div className="sd-update-text">
            <b>Update available</b>
            <span>{entry.name} changed its loadout since you installed it.</span>
          </div>
          <button className="btn sm btn-primary sd-update-btn" onClick={onUpdate}>
            <Icon.play width={13} height={13} /> Update &amp; play
          </button>
        </div>
      ) : null}

      {blockers > 0 ? (
        <div className="sd-compat is-blocked" role="alert">
          <Icon.info width={16} height={16} />
          <div>
            <b>{blockers} {blockers === 1 ? "mod needs" : "mods need"} a compatible version</b>
            <span>Choose a Minecraft {pack?.mcVersion} build below, or ask the host to update the loadout if none exists.</span>
          </div>
        </div>
      ) : repaired + updates > 0 ? (
        <div className="sd-compat" role="status">
          <Icon.check width={16} height={16} />
          <div>
            <b>{repaired > 0 ? `${repaired} compatibility ${repaired === 1 ? "fix" : "fixes"} ready` : `${updates} ${updates === 1 ? "update" : "updates"} ready`}</b>
            <span>
              Beacon will apply the selected versions
              {dependencies > 0
                ? ` and add ${dependencies} required ${dependencies === 1 ? "library" : "libraries"}`
                : ""} next time you play.
            </span>
          </div>
        </div>
      ) : compatibility.status === "loading" ? (
        <div className="sd-compat is-checking" role="status">
          <Icon.spinner className="spin" width={15} height={15} />
          Checking mod compatibility for Minecraft {pack?.mcVersion}…
        </div>
      ) : null}

      {pack && count > 0 ? (
        <div className="sd-loadout-meta">
          {loaderLabel ? <span>{loaderLabel}</span> : null}
          {loaderLabel ? <span className="sd-dot">·</span> : null}
          <span>
            {count} {count === 1 ? "mod" : "mods"}
          </span>
          <span className="sd-dot">·</span>
          <span className="tnum">{formatBytes(totalSize)}</span>
        </div>
      ) : null}

      {hasOptional ? (
        <p className="sd-section-hint">
          Optional extras are on by default. Switch off any you don&apos;t want —
          changes apply next time you play.
        </p>
      ) : null}

      {loading ? (
        <div className="sd-state">
          <Icon.spinner className="spin" width={15} height={15} /> Loading the loadout…
        </div>
      ) : manifest.status === "error" ? (
        <div className="sd-state">
          <span className="muted">Couldn&apos;t load the mod list.</span>
          <button className="btn sm" onClick={onRefresh}>
            <Icon.refresh width={13} height={13} /> Retry
          </button>
        </div>
      ) : manifest.pack.mods.length === 0 ? (
        <div className="sd-state muted">
          No mods — just {labelLoader(manifest.pack.loader)} {manifest.pack.mcVersion}.
        </div>
      ) : (
        <div className="sd-modlist">
          <ModList
            mods={manifest.pack.mods}
            disabledKeys={disabled}
            onToggle={toggleMod}
            compatibility={compatibilityMap}
            versionOverrides={entry.modVersionOverrides}
            versionPolicy={modUpdatePolicy}
            onVersionChange={(key, choice) =>
              setServerModVersionOverride(entry.loadoutId, key, choice)
            }
          />
        </div>
      )}
    </section>
  );
}

/* ── Player add-ons ──────────────────────────────────────────────────────── */
function AddonsSection({
  entry,
  manifest,
}: {
  entry: InstalledServer;
  manifest: ManifestState;
}) {
  const activeLoader = manifest.status === "ready" ? manifest.pack.loader : entry.loader;
  const activeMcVersion =
    manifest.status === "ready" ? manifest.pack.mcVersion : entry.mcVersion;
  // Version search and compatibility must wait for the live manifest. The
  // installed entry is only a historical label and may still say 26.1 after
  // the beacon moves to 26.2; querying it creates stale choices and a second,
  // wasted provider request as soon as the manifest arrives.
  const canAdd = manifest.status === "ready" && isClientPackLoader(activeLoader);
  const { modUpdatePolicy } = useSettings();
  const [extras, setExtras] = useState<ClientModEntry[]>(() => entry.extraMods ?? []);
  const [searching, setSearching] = useState(false);

  const commit = (next: ClientModEntry[]) => {
    setExtras(next);
    setServerExtraMods(entry.loadoutId, next);
  };
  // A pick arrives as one batch (the mod + its required dependencies); commit
  // it atomically so per-entry calls can't race a stale `extras` closure.
  const onAdd = (mods: ClientModEntry[]) => {
    const next = [...extras];
    for (const mod of mods) {
      const key = clientModKey(mod);
      if (next.some((e) => clientModKey(e) === key)) continue;
      next.push(mod);
    }
    if (next.length !== extras.length) commit(next);
  };
  const onRemove = (key: string) => {
    commit(extras.filter((e) => clientModKey(e) !== key));
    setServerModVersionOverride(entry.loadoutId, key, null);
  };

  const compatibilityPack = useMemo(
    () => manifest.status === "ready"
      ? { mods: extras, loader: activeLoader, mcVersion: activeMcVersion }
      : null,
    [extras, activeLoader, activeMcVersion, manifest.status],
  );
  const compatibility = useModCompatibility({
    pack: compatibilityPack,
    policy: modUpdatePolicy,
    overrides: entry.modVersionOverrides,
  });
  const compatibilityMap = useMemo(
    () => new Map(
      compatibility.status === "ready"
        ? compatibility.report.results.map((item) => [clientModKey(item.original), item])
        : [],
    ),
    [compatibility],
  );
  const blockers = compatibility.status === "ready" ? compatibility.report.blockers.length : 0;

  const addedKeys = useMemo(() => {
    const keys = new Set<string>();
    const add = (m: { projectId: string; slug: string }) => {
      if (m.projectId) keys.add(m.projectId);
      if (m.slug) keys.add(m.slug);
    };
    if (manifest.status === "ready") manifest.pack.mods.forEach(add);
    extras.forEach(add);
    return keys;
  }, [manifest, extras]);

  return (
    <section className="sd-section">
      <div className="sd-section-head">
        <h2>Your add-ons</h2>
        {extras.length > 0 ? (
          <span className="sd-section-count tnum">{extras.length}</span>
        ) : null}
        {canAdd ? (
          <button className="btn sm sd-add" onClick={() => setSearching(true)}>
            <Icon.plus width={14} height={14} /> Add mods
          </button>
        ) : null}
      </div>

      {!canAdd ? (
        <div className="sd-state muted">Client add-ons are available on modded servers.</div>
      ) : extras.length === 0 ? (
        <div className="sd-addons-empty">
          <span className="sd-addons-empty-ico" aria-hidden>
            <Icon.puzzle width={22} height={22} />
          </span>
          <p>
            Bring your own client mods — shaders, minimaps, tweaks — on top of this
            server&apos;s pack.
          </p>
          <button className="btn btn-primary sm" onClick={() => setSearching(true)}>
            <Icon.plus width={14} height={14} /> Add mods
          </button>
        </div>
      ) : (
        <>
          {blockers > 0 ? (
            <div className="sd-compat is-blocked" role="alert">
              <Icon.info width={15} height={15} />
              <div>
                <b>{blockers} add-on {blockers === 1 ? "needs" : "need"} attention</b>
                <span>Choose a compatible version or remove it before playing.</span>
              </div>
            </div>
          ) : null}
          <div className="sd-modlist sd-addonlist">
            <ModList
              mods={extras}
              compatibility={compatibilityMap}
              versionOverrides={entry.modVersionOverrides}
              versionPolicy={modUpdatePolicy}
              onVersionChange={(key, choice) =>
                setServerModVersionOverride(entry.loadoutId, key, choice)
              }
              onRemove={onRemove}
            />
          </div>
          <p className="sd-section-hint">
            {compatibility.status === "loading"
              ? "Checking compatible versions…"
              : "Updates and version choices apply next time you play."}
          </p>
        </>
      )}

      {searching ? (
        <ModSearch
          serverName={entry.name}
          loader={activeLoader}
          mcVersion={activeMcVersion}
          addedKeys={addedKeys}
          onAdd={onAdd}
          onClose={() => setSearching(false)}
        />
      ) : null}
    </section>
  );
}

/** Compact "time since" for the last-played timestamp. */
function sinceLabel(epochMs: number, now: number = Date.now()): string {
  if (!epochMs) return "Never";
  const secs = Math.max(0, Math.round((now - epochMs) / 1000));
  if (secs < 60) return "Just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? "day" : "days"} ago`;
  const weeks = Math.round(days / 7);
  return `${weeks} ${weeks === 1 ? "week" : "weeks"} ago`;
}

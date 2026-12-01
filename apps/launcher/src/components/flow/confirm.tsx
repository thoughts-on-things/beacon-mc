import { useEffect, useMemo, useState } from "react";

import {
  clientModKey,
  launchLoaderLabel,
  type LaunchManifest,
} from "@beacon/shared/client-pack";

import { errorMessage } from "../../lib/errors";
import { formatBytes } from "../../lib/format";
import { fetchLoadoutManifest } from "../../lib/loadout";
import { useDataDir } from "../../lib/paths";
import { shortPath, useSettings } from "../../lib/settings";
import { useModCompatibility } from "../../lib/use-mod-compatibility";
import { BeaconGlobe } from "../beacon-globe";
import { Icon } from "../icons";
import { ModList } from "../mod-list";
import { FlowShell } from "./flow-shell";

/**
 * Confirm loadout — the install decision before a real launch. Reached from a
 * `beacon://play` deep link or from Browse (which resolves the beacon's play
 * target first); either way the beacon's origin is present, and the loadout's
 * client pack is fetched live from it to build the install summary. A missing
 * origin is a programming error, surfaced honestly (never a mock fixture).
 */
export function ConfirmScreen({
  loadoutId,
  beaconOrigin,
  onInstall,
  onCancel,
}: {
  loadoutId: string | null;
  beaconOrigin: string | null;
  onInstall: () => void;
  onCancel: () => void;
}) {
  if (!beaconOrigin || !loadoutId) {
    return (
      <FlowShell className="flow-confirm">
        <div className="cf-left">
          <div className="fl-eyebrow">
            <i />
            Joining via Beacon
          </div>
          <h1 className="cf-name">Nothing to install</h1>
          <p className="cf-tagline">
            This server has no Beacon link to resolve. Open it on the web to
            install and join.
          </p>
          <div className="cf-actions">
            <button className="btn btn-primary lg" onClick={onCancel}>
              Back to library
            </button>
          </div>
        </div>
      </FlowShell>
    );
  }
  return (
    <RealConfirm
      beaconOrigin={beaconOrigin}
      loadoutId={loadoutId}
      onInstall={onInstall}
      onCancel={onCancel}
    />
  );
}

/* ── Real: resolved from the beacon's loadout manifest ───────────────── */
type RealState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; pack: LaunchManifest };

function RealConfirm({
  beaconOrigin,
  loadoutId,
  onInstall,
  onCancel,
}: {
  beaconOrigin: string;
  loadoutId: string;
  onInstall: () => void;
  onCancel: () => void;
}) {
  const dataDir = useDataDir();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<RealState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    fetchLoadoutManifest({ beaconOrigin, loadoutId }, controller.signal)
      .then((pack) => setState({ status: "ready", pack }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: "error",
          message: errorMessage(error, "Could not load this loadout."),
        });
      });
    return () => controller.abort();
  }, [beaconOrigin, loadoutId, attempt]);

  return (
    <FlowShell
      className="flow-confirm"
      aside={
        <div className="cf-globe">
          <BeaconGlobe height={460} />
        </div>
      }
    >
      <div className="cf-left">
        <div className="fl-eyebrow">
          <i />
          Joining via Beacon
        </div>

        {state.status === "loading" ? (
          <div className="cf-state">
            <Icon.spinner className="spin" width={18} height={18} />
            <span>Resolving this loadout from {originHost(beaconOrigin)}…</span>
          </div>
        ) : state.status === "error" ? (
          <>
            <h1 className="cf-name">Could not load this loadout</h1>
            <p className="cf-tagline">{state.message}</p>
            <div className="cf-actions">
              <button
                className="btn btn-primary lg"
                onClick={() => setAttempt((n) => n + 1)}
              >
                <Icon.refresh width={16} height={16} /> Try again
              </button>
              <button className="btn lg" onClick={onCancel}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <ReadyBody
            pack={state.pack}
            origin={beaconOrigin}
            dataDir={dataDir}
            onInstall={onInstall}
            onCancel={onCancel}
          />
        )}
      </div>
    </FlowShell>
  );
}

function ReadyBody({
  pack,
  origin,
  dataDir,
  onInstall,
  onCancel,
}: {
  pack: LaunchManifest;
  origin: string;
  dataDir: string | null;
  onInstall: () => void;
  onCancel: () => void;
}) {
  const [modsOpen, setModsOpen] = useState(false);
  const { modUpdatePolicy } = useSettings();
  const compatibility = useModCompatibility({ pack, policy: modUpdatePolicy });
  const compatibilityMap = useMemo(
    () => new Map(
      compatibility.status === "ready"
        ? compatibility.report.results.map((item) => [clientModKey(item.original), item])
        : [],
    ),
    [compatibility],
  );
  const blockers = compatibility.status === "ready" ? compatibility.report.blockers.length : 0;
  const repaired = compatibility.status === "ready"
    ? compatibility.report.results.filter((item) => item.status === "repaired").length
    : 0;
  const updates = compatibility.status === "ready"
    ? compatibility.report.results.filter((item) => item.status === "updated").length
    : 0;
  const unchecked = compatibility.status === "ready"
    ? compatibility.report.results.filter((item) => item.status === "unchecked").length
    : 0;
  const dependencies = compatibility.status === "ready"
    ? compatibility.report.dependencies.length
    : 0;
  const totalBytes = pack.mods.reduce((sum, m) => sum + m.fileSizeBytes, 0);
  const required = pack.mods.filter((m) => m.required).length;
  const hasMods = pack.mods.length > 0;
  const modsValue =
    required < pack.mods.length
      ? `${pack.mods.length} (${required} required)`
      : String(pack.mods.length);
  // A vanilla manifest has no loader to speak of — say so instead of
  // rendering a bare "Vanilla" under a "Mod loader" heading.
  const loaderValue =
    pack.loader === "vanilla"
      ? "None (vanilla client)"
      : `${launchLoaderLabel(pack.loader)} ${pack.loaderVersion}`.trim();

  return (
    <>
      <h1 className="cf-name">{pack.name}</h1>
      {pack.summary ? <p className="cf-tagline">{pack.summary}</p> : null}
      <div className="cf-host">{originHost(origin)}</div>
      {compatibility.status === "loading" ? (
        <div className="cf-compat is-checking" role="status">
          <Icon.spinner className="spin" width={15} height={15} />
          Checking {pack.mods.length} {pack.mods.length === 1 ? "mod" : "mods"} for Minecraft {pack.mcVersion}…
        </div>
      ) : blockers > 0 ? (
        <div className="cf-compat is-blocked" role="alert">
          <Icon.info width={16} height={16} />
          <div>
            <b>{blockers} incompatible {blockers === 1 ? "mod" : "mods"}</b>
            <span>No installation will start. Expand Mods to see what needs a host update.</span>
          </div>
        </div>
      ) : repaired + updates > 0 ? (
        <div className="cf-compat" role="status">
          <Icon.check width={16} height={16} />
          <div>
            <b>{repaired > 0 ? `${repaired} compatibility ${repaired === 1 ? "fix" : "fixes"} ready` : `${updates} mod ${updates === 1 ? "update" : "updates"} ready`}</b>
            <span>
              Beacon selected builds made for Minecraft {pack.mcVersion}
              {dependencies > 0
                ? ` and will add ${dependencies} required ${dependencies === 1 ? "library" : "libraries"}`
                : ""}.
            </span>
          </div>
        </div>
      ) : unchecked > 0 ? (
        <div className="cf-compat is-unchecked" role="status">
          <Icon.info width={15} height={15} />
          Could not verify {unchecked} {unchecked === 1 ? "mod" : "mods"}; the signed loadout versions will be used.
        </div>
      ) : null}
      <div className="cf-summary">
        <div className="cf-row">
          <span className="k">Minecraft client</span>
          <span className="v">{pack.mcVersion}</span>
        </div>
        <div className="cf-row">
          <span className="k">Mod loader</span>
          <span className="v">{loaderValue}</span>
        </div>
        {hasMods ? (
          <button
            type="button"
            className={"cf-row cf-row-toggle" + (modsOpen ? " open" : "")}
            onClick={() => setModsOpen((open) => !open)}
            aria-expanded={modsOpen}
          >
            <span className="k">Mods</span>
            <span className="v">
              {modsValue}
              <Icon.chevron className="cf-chev" width={14} height={14} />
            </span>
          </button>
        ) : (
          <div className="cf-row">
            <span className="k">Mods</span>
            <span className="v">None</span>
          </div>
        )}
        {hasMods && modsOpen ? (
          <div className="cf-modlist">
            <ModList mods={pack.mods} compatibility={compatibilityMap} />
          </div>
        ) : null}
        <div className="cf-row">
          <span className="k">Download size</span>
          <span className="v acc">{formatBytes(totalBytes)}</span>
        </div>
        <div className="cf-row">
          <span className="k">Install to</span>
          <span className="v mono">
            {dataDir ? shortPath(dataDir) : "Beacon data folder"}
          </span>
        </div>
      </div>
      <div className="cf-actions">
        <button
          className="btn btn-primary lg"
          onClick={onInstall}
          disabled={compatibility.status === "loading" || blockers > 0}
        >
          {compatibility.status === "loading" ? (
            <Icon.spinner className="spin" width={16} height={16} />
          ) : (
            <Icon.download width={16} height={16} />
          )}
          {blockers > 0 ? "Resolve compatibility first" : "Install & Play"}
        </button>
        <button className="btn lg" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <div className="cf-note">
        <Icon.refresh /> Beacon checks Minecraft compatibility and keeps this
        loadout in sync automatically.
      </div>
    </>
  );
}

/** Host (+ port) of a beacon origin, for the "joining via" line. */
function originHost(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

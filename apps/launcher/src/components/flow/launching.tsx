import { useEffect, useState } from "react";

import { BeaconMark } from "@thoughts-on-things/beacon-ui";
import {
  classpathSeparatorFor,
  extraModsNotInPack,
  runLaunch,
  type LaunchHandle,
  type LaunchProgress,
  type PlayTarget,
} from "@beacon/launch";
import { invoke } from "@tauri-apps/api/core";
import { clientModKey } from "@beacon/shared/client-pack";

import { resolveIdentity } from "../../lib/auth";
import { getStoredBeaconSession } from "../../lib/beacon-session";
import { errorMessage } from "../../lib/errors";
import { LAUNCH_STEPS, launchStepState } from "../../lib/launch-steps";
import {
  getServerDisabledMods,
  getServerExtraMods,
  getServerModVersionOverrides,
  recordLaunch,
} from "../../lib/library";
import { fetchLoadoutManifest } from "../../lib/loadout";
import {
  compatibilityError,
  resolveModCompatibility,
} from "../../lib/mod-compatibility";
import { createNativePorts, launcherTarget } from "../../lib/ports";
import { getSettings, parseJvmArgs } from "../../lib/settings";
import { isTauri } from "../../lib/tauri";
import { Icon } from "../icons";
import { FlowShell } from "./flow-shell";
import { GameSession } from "./game-session";

/**
 * Launching — the hand-off to the game.
 *
 * Every launch carries the beacon's origin — from a `beacon://play` deep link,
 * from Browse (resolved via the beacon's `/api/play`), or from the stored
 * install record on a Library re-launch. The `@beacon/launch` engine runs over
 * the native ports: resolve → download+verify → Java → spawn, with live
 * progress. A missing origin is a programming error, surfaced as an honest error
 * (never a mock end-state).
 */
export function LaunchingScreen({
  loadoutId,
  beaconOrigin,
  onBack,
  onNeedSignIn,
}: {
  loadoutId: string | null;
  beaconOrigin: string | null;
  onBack: () => void;
  /** Called when the launch can't resolve a signed-in identity (token expired
   *  / revoked) — routes back to sign-in, parking this loadout for replay. */
  onNeedSignIn: () => void;
}) {
  if (!beaconOrigin || !loadoutId) {
    return (
      <LaunchFailed
        message="This server has no Beacon link to launch from. Open it on the web to install."
        onBack={onBack}
      />
    );
  }
  return (
    <RealLaunch
      beaconOrigin={beaconOrigin}
      loadoutId={loadoutId}
      onBack={onBack}
      onNeedSignIn={onNeedSignIn}
    />
  );
}

/** The launch-failed end-state, shared by the guard above and a runtime error. */
function LaunchFailed({
  message,
  onBack,
  onRetry,
}: {
  message: string;
  onBack: () => void;
  onRetry?: () => void;
}) {
  return (
    <FlowShell>
      <div className="flow-center">
        <div className="launch-beacon is-error">
          <BeaconMark size={56} />
        </div>
        <div className="fl-eyebrow">
          <i />
          Launch failed
        </div>
        <h1 className="signin-title">Couldn’t start the game</h1>
        <div className="launch-status">{message}</div>
        <div className="cf-actions" style={{ marginTop: 18 }}>
          {onRetry ? (
            <button className="btn btn-primary lg" onClick={onRetry}>
              <Icon.refresh width={16} height={16} /> Try again
            </button>
          ) : null}
          <button className="btn lg" onClick={onBack}>
            Back to library
          </button>
        </div>
      </div>
    </FlowShell>
  );
}

/* ── Real: the engine drives a live install + spawn ──────────────────── */
type LaunchState =
  | { status: "running"; progress: LaunchProgress | null }
  | { status: "playing"; handle: LaunchHandle }
  | { status: "error"; message: string };

function RealLaunch({
  beaconOrigin,
  loadoutId,
  onBack,
  onNeedSignIn,
}: {
  beaconOrigin: string;
  loadoutId: string;
  onBack: () => void;
  onNeedSignIn: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LaunchState>({ status: "running", progress: null });
  // The resolved manifest's display facts: the heading, and whether the
  // launch auto-joins (the beacon advertised its address), which the
  // end-state copy reflects.
  const [server, setServer] = useState<{ name: string; autoJoins: boolean } | null>(null);

  useEffect(() => {
    if (!isTauri()) {
      setState({ status: "error", message: "Launching is only available in the desktop app." });
      return;
    }
    let cancelled = false;
    setState({ status: "running", progress: null });

    // Coalesce progress into one render per animation frame: the engine
    // reports twice per artifact (thousands of events on a fresh modpack
    // install), and re-rendering the screen for each would chew CPU the
    // downloads could be using.
    //
    // `finished` gates the flush: the engine's final report ("done") schedules
    // a frame, but `runLaunch` resolves in a microtask — so the "playing"
    // transition lands BEFORE that frame fires, and an ungated flush would
    // overwrite it back to the stepper, freezing "Starting the game" forever.
    let pendingProgress: LaunchProgress | null = null;
    let progressRaf = 0;
    let finished = false;
    const onProgress = (progress: LaunchProgress) => {
      if (finished) return;
      pendingProgress = progress;
      if (progressRaf) return;
      progressRaf = requestAnimationFrame(() => {
        progressRaf = 0;
        if (!cancelled && !finished && pendingProgress) {
          setState({ status: "running", progress: pendingProgress });
        }
      });
    };

    (async () => {
      try {
        // The dev server is online-mode: resolve the signed-in Minecraft session
        // first (fresh access token from the keychain refresh token via the
        // shared exchange). No session = the stored login expired → re-sign-in.
        // A `MinecraftAuthError` (no Java profile, child account, …) surfaces as
        // a launch error with its message.
        const identity = await resolveIdentity();
        if (cancelled) return;
        if (!identity) {
          onNeedSignIn();
          return;
        }

        // Resolve the loadout's client pack once up front: it's the same trust-
        // gated manifest the engine fetches, and it carries the identity we
        // record on success (name/summary/loader/version) so the Library can
        // re-launch this server forever. This also links the launcher's Beacon
        // session for a member-only loadout (or throws an actionable
        // `BeaconLinkError` when the member can't be authorized).
        const loadoutTarget = { beaconOrigin, loadoutId };
        const pack = await fetchLoadoutManifest(loadoutTarget);
        if (cancelled) return;
        setServer({ name: pack.name, autoJoins: Boolean(pack.serverAddress) });

        // The session the fetch above linked (if this loadout was member-only):
        // hand it to the engine so its own manifest fetch is authorized too.
        const beaconSession = await getStoredBeaconSession(beaconOrigin);

        // Take the launch knobs once, NOT via effect deps: the async settings
        // hydration (or an edit on the Settings screen) must never tear down
        // and re-run an in-flight launch — that could spawn two JVMs.
        const { memoryGb, javaRuntime, jvmArgs, windowSize, modUpdatePolicy } = getSettings();
        // The player's per-server optional-mod opt-outs (from the sheet); the
        // engine prunes them from the pack before download + spawn.
        const disabledModKeys = getServerDisabledMods(loadoutId);
        // The client mods the player added on top of this server's loadout; the
        // engine merges them into the manifest (trust-gated) before installing.
        const extraModEntries = getServerExtraMods(loadoutId);
        const activeExtraMods = extraModsNotInPack(pack.mods, extraModEntries);
        const modVersionOverrides = getServerModVersionOverrides(loadoutId);

        // Reconcile every curated and player-added mod against the manifest's
        // exact Minecraft + loader before the engine downloads anything. This
        // repairs the common "server moved to 26.2, pack still points at 26.1"
        // failure and turns a genuinely unsupported mod into launcher guidance
        // instead of Fabric's raw incompatibility screen.
        const compatibility = await resolveModCompatibility({
          mods: [...pack.mods, ...activeExtraMods],
          loader: pack.loader,
          mcVersion: pack.mcVersion,
          policy: modUpdatePolicy,
          overrides: modVersionOverrides,
        });
        const compatibilityFailure = compatibilityError(compatibility, pack.mcVersion);
        if (compatibilityFailure) throw compatibilityFailure;
        const selectedByKey = new Map(
          compatibility.results.flatMap((item) =>
            item.selected ? [[clientModKey(item.original), item.selected] as const] : [],
          ),
        );
        const packKeys = new Set(pack.mods.map(clientModKey));
        const modVersionEntries = compatibility.replacements.filter((mod) =>
          packKeys.has(clientModKey(mod)),
        );
        const selectedExtraMods = activeExtraMods.map(
          (mod) => selectedByKey.get(clientModKey(mod)) ?? mod,
        );
        const effectiveExtraMods = extraModsNotInPack(pack.mods, [
          ...selectedExtraMods,
          ...compatibility.dependencies,
        ]);

        const platform = await launcherTarget();
        const instanceDir = await invoke<string>("instance_dir", { loadoutId });

        // Carry the player's Minecraft options (video/audio/controls) into
        // this instance before boot — newest options.txt across instances
        // wins, and the Rust side honors the "Per server" opt-out (see
        // game_options.rs). Best-effort: a copy failure must never block play.
        await invoke("game_options_sync", { loadoutId }).catch(() => {});

        // Record the beacon in this instance's multiplayer list, so a player
        // who disconnects without quitting the client can rejoin it from the
        // in-game list — quick play boots onto the server but never saves it.
        // Seed-if-absent on the Rust side, so a list the player later edits is
        // left alone (see server_list.rs). Best-effort, like the options sync.
        if (pack.serverAddress) {
          await invoke("server_list_seed", {
            loadoutId,
            name: pack.name,
            address: pack.serverAddress,
          }).catch(() => {});
        }
        const ports = createNativePorts({
          loadoutId,
          instanceDir,
          platform,
          preferBundled: javaRuntime === "bundled",
          onProgress,
          beaconOrigin,
          beaconSession,
        });
        const target: PlayTarget = loadoutTarget;
        // Derive the classpath separator from the SAME platform the resolver
        // uses (";" on Windows, where ":" would break on drive letters).
        const handle = await runLaunch(target, ports, {
          identity,
          maxMemoryMib: memoryGb * 1024,
          platform,
          classpathSeparator: classpathSeparatorFor(platform.os),
          disabledModKeys,
          extraModEntries: effectiveExtraMods,
          modVersionEntries,
          extraJvmArgs: parseJvmArgs(jvmArgs),
          ...(windowSize
            ? { windowWidth: windowSize.width, windowHeight: windowSize.height }
            : {}),
        });
        // The JVM is spawned: stop accepting progress and drop any frame the
        // final report queued, so it can't clobber the "playing" state below.
        finished = true;
        cancelAnimationFrame(progressRaf);
        progressRaf = 0;
        // Record the install/play so the Library, Downloads, and globe have a
        // real entry — and bump lastPlayedAt every launch.
        recordLaunch({
          loadoutId,
          beaconOrigin,
          name: pack.name,
          summary: pack.summary,
          loader: pack.loader,
          mcVersion: pack.mcVersion,
          // The pack we just synced — lets the Library/sheet flag a future
          // operator change as an available update.
          installedHash: pack.hash,
        });
        if (!cancelled) setState({ status: "playing", handle });
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            message: errorMessage(error, "The launch failed."),
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(progressRaf);
    };
  }, [beaconOrigin, loadoutId, attempt, onNeedSignIn]);

  if (state.status === "error") {
    return (
      <LaunchFailed
        message={state.message}
        onBack={onBack}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    );
  }

  if (state.status === "playing") {
    return (
      <GameSession
        serverName={server?.name ?? null}
        autoJoins={server?.autoJoins ?? false}
        handle={state.handle}
        onBack={onBack}
        onRelaunch={() => setAttempt((n) => n + 1)}
      />
    );
  }

  return <RunningView serverName={server?.name ?? null} progress={state.progress} onBack={onBack} />;
}

/** The live install view: a phase stepper with a determinate bar on the
 *  download step. Pure (derives everything from `progress`), so it renders the
 *  same whether driven by the engine or a preview harness. */
function RunningView({
  serverName,
  progress,
  onBack,
}: {
  serverName: string | null;
  progress: LaunchProgress | null;
  onBack: () => void;
}) {
  const phase = progress?.phase ?? "resolve";
  const downloading = phase === "download" && (progress?.totalBytes ?? 0) > 0;
  const pct = downloading
    ? Math.min(100, Math.round((progress!.completedBytes / progress!.totalBytes) * 100))
    : 0;

  return (
    <FlowShell>
      <div className="flow-center">
        <div className="launch-beacon">
          <div className="launch-beam" />
          <BeaconMark size={56} />
        </div>
        <div className="fl-eyebrow">
          <i />
          Launching
        </div>
        <h1 className="signin-title">{serverName ?? "Getting things ready"}</h1>
        <div className="launch-sub">
          {serverName
            ? "Setting up your client so you can play."
            : "Resolving this loadout…"}
        </div>

        <ol className="launch-steps">
          {LAUNCH_STEPS.map((label, i) => {
            const stepState = launchStepState(phase, i);
            return (
              <li key={label} className={`lstep is-${stepState}`}>
                <span className="lstep-ico" aria-hidden>
                  {stepState === "done" ? (
                    <Icon.check width={12} height={12} />
                  ) : stepState === "active" ? (
                    <Icon.spinner className="spin" width={13} height={13} />
                  ) : null}
                </span>
                <div className="lstep-body">
                  <span className="lstep-label">{label}</span>
                  {stepState === "active" ? (
                    i === 1 && downloading ? (
                      <>
                        <div className="bar lstep-bar">
                          <i style={{ width: `${pct}%` }} />
                        </div>
                        <span className="lstep-meta">
                          {progress?.detail ? `${friendlyArtifact(progress.detail)} · ` : ""}
                          {fmtBytes(progress!.completedBytes)} /{" "}
                          {fmtBytes(progress!.totalBytes)} · {pct}%
                        </span>
                      </>
                    ) : (
                      <div className="bar indeterminate thin lstep-bar">
                        <i />
                      </div>
                    )
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>

        <div className="launch-tip">
          <Icon.info /> First launch downloads the client, mods, and (if needed) a Java
          runtime. Forge and NeoForge also prepare their loader profile once.
          Next time it’s instant.
        </div>
        <button className="btn" style={{ marginTop: 6 }} onClick={onBack}>
          Cancel
        </button>
      </div>
    </FlowShell>
  );
}

/** Bytes to a compact human size. */
function fmtBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** Last path segment of an instance-relative artifact path. */
function baseName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

/**
 * A human label for the artifact currently downloading. Most of a fresh install
 * is content-addressed game assets whose filename is a bare sha1 (e.g.
 * `assets/objects/c1/c157c5…`), which reads as gibberish — collapse those and
 * the many libraries to a category, and keep real mod jar names.
 */
function friendlyArtifact(path: string): string {
  if (path.startsWith("assets/")) return "Game assets";
  if (path.startsWith("libraries/")) return "Libraries";
  if (path === "client.jar") return "Minecraft client";
  return baseName(path); // mods/<name>.jar — the informative case
}

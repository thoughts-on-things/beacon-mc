import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { ensureAccount, useAccount } from "../lib/auth";
import { resetLibrary } from "../lib/library";
import { openDataDir, removeAllData, useDataDir } from "../lib/paths";
import type { UpdaterController } from "../lib/use-updater";
import {
  MEMORY_MAX_GB,
  MEMORY_MIN_GB,
  resetSettingsToDefaults,
  shortPath,
  updateSettings,
  useSettings,
  WINDOW_MAX_PX,
  WINDOW_MIN_PX,
} from "../lib/settings";
import { Icon } from "./icons";
import { PlayerAvatar } from "./player-avatar";

/**
 * Settings — Java runtime, memory, the hermetic data folder, and the signed-in
 * account. Game settings persist (see `lib/settings.ts`) and survive a reload;
 * "Sign out" is wired to the real nav event.
 */
export function SettingsView({
  onSignOut,
  updater,
}: {
  onSignOut: () => void;
  updater: UpdaterController;
}) {
  const {
    javaRuntime,
    memoryGb,
    syncGameOptions,
    jvmArgs,
    windowSize,
    modUpdatePolicy,
  } = useSettings();
  const dataDir = useDataDir();
  const account = useAccount();

  // Resolve the signed-in account for display if it isn't cached yet (e.g. after
  // a cold start that went straight to the Library). Best-effort, no-op off-Tauri.
  useEffect(() => {
    void ensureAccount();
  }, []);

  const username = account?.username ?? "Signed in";

  const onRemoveAllData = async () => {
    const ok = globalThis.confirm(
      "Remove all Beacon data? This deletes every downloaded runtime, instance, mod, and world save, and signs you out. This cannot be undone.",
    );
    if (!ok) return;
    try {
      await removeAllData();
    } finally {
      // The wipe clears the keychain token FIRST (before the folder), so the
      // account is gone even if folder removal then fails. Reflect signed-out
      // and reset local state unconditionally — the in-memory account store
      // can't be reached from Rust, and a stale signed-in UI would contradict
      // the now-cleared credential.
      resetSettingsToDefaults();
      resetLibrary();
      onSignOut();
    }
  };

  return (
    <div className="lw-content">
      <div className="content-scroll set-scroll">
        <div className="page-head">
          <h1>Settings</h1>
        </div>

        <section className="set-section">
          <h3>Game</h3>

          <div className="set-row">
            <div className="set-label">
              <b>Java runtime</b>
              <span>Beacon bundles a tested runtime, or use your own.</span>
            </div>
            <div className="seg">
              <button
                className={javaRuntime === "bundled" ? "on" : ""}
                aria-pressed={javaRuntime === "bundled"}
                onClick={() => updateSettings({ javaRuntime: "bundled" })}
              >
                Bundled
              </button>
              <button
                className={javaRuntime === "system" ? "on" : ""}
                aria-pressed={javaRuntime === "system"}
                onClick={() => updateSettings({ javaRuntime: "system" })}
              >
                System
              </button>
            </div>
          </div>

          <div className="set-row">
            <div className="set-label">
              <b>Memory</b>
              <span>RAM allocated to the game.</span>
            </div>
            <MemoryStick
              valueGb={memoryGb}
              onChange={(gb) => updateSettings({ memoryGb: gb })}
            />
          </div>

          <div className="set-row">
            <div className="set-label">
              <b>Minecraft options</b>
              <span>
                Keep video, audio, and control settings the same on every
                server, or let each server keep its own.
              </span>
            </div>
            <div className="seg">
              <button
                className={syncGameOptions ? "on" : ""}
                aria-pressed={syncGameOptions}
                onClick={() => updateSettings({ syncGameOptions: true })}
              >
                Shared
              </button>
              <button
                className={!syncGameOptions ? "on" : ""}
                aria-pressed={!syncGameOptions}
                onClick={() => updateSettings({ syncGameOptions: false })}
              >
                Per server
              </button>
            </div>
          </div>

          <div className="set-row">
            <div className="set-label">
              <b>Mod versions</b>
              <span>{modPolicyDescription(modUpdatePolicy)}</span>
            </div>
            <div className="seg" aria-label="Default mod version policy">
              <button
                className={modUpdatePolicy === "compatible" ? "on" : ""}
                aria-pressed={modUpdatePolicy === "compatible"}
                onClick={() => updateSettings({ modUpdatePolicy: "compatible" })}
              >
                Compatible
              </button>
              <button
                className={modUpdatePolicy === "latest" ? "on" : ""}
                aria-pressed={modUpdatePolicy === "latest"}
                onClick={() => updateSettings({ modUpdatePolicy: "latest" })}
              >
                Latest
              </button>
              <button
                className={modUpdatePolicy === "loadout" ? "on" : ""}
                aria-pressed={modUpdatePolicy === "loadout"}
                onClick={() => updateSettings({ modUpdatePolicy: "loadout" })}
              >
                Loadout
              </button>
            </div>
          </div>

        </section>

        <section className="set-section">
          <h3>Advanced</h3>

          <div className="set-row">
            <div className="set-label">
              <b>Window size</b>
              <span>
                Open the game at a fixed size, or let Minecraft pick its own.
              </span>
            </div>
            <WindowSizeControl
              value={windowSize}
              onChange={(next) => updateSettings({ windowSize: next })}
            />
          </div>

          <div className="set-row set-row-stacked">
            <div className="set-label">
              <b>JVM arguments</b>
              <span>
                Extra flags passed to Java, after Beacon&apos;s own. For tuning
                only. A bad flag can stop the game from starting.
              </span>
            </div>
            <div className="field set-jvm-field">
              <input
                value={jvmArgs}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                placeholder="-XX:+UseG1GC -Dfile.encoding=UTF-8"
                onChange={(e) => updateSettings({ jvmArgs: e.target.value })}
              />
            </div>
          </div>
        </section>

        <section className="set-section">
          <h3>Data</h3>
          <div className="set-row">
            <div className="set-label">
              <b>Data folder</b>
              <span>Java, game files, mods, and saves all live here.</span>
            </div>
            <div className="set-dir">
              <div className="field set-dir-field">
                <input
                  value={dataDir ? shortPath(dataDir) : "…"}
                  title={dataDir ?? ""}
                  readOnly
                />
              </div>
              <button className="btn" onClick={() => void openDataDir()} disabled={!dataDir}>
                Open
              </button>
            </div>
          </div>
          <div className="set-row">
            <div className="set-label">
              <b>Remove all data</b>
              <span>
                Delete every downloaded runtime, instance, and setting, and
                sign out.
              </span>
            </div>
            <button className="btn btn-ghost set-signout" onClick={onRemoveAllData}>
              <Icon.trash width={14} height={14} /> Remove…
            </button>
          </div>
        </section>

        <section className="set-section">
          <h3>Updates</h3>
          <div className="set-row">
            <div className="set-label">
              <b>Launcher version</b>
              <span>
                {updater.supported
                  ? "Beacon checks for updates automatically and installs them when you restart."
                  : "Updates are managed by the installed app."}
              </span>
            </div>
            <UpdatesControl updater={updater} />
          </div>
        </section>

        <section className="set-section">
          <h3>Account</h3>
          <div className="set-account">
            <div className="acct">
              <PlayerAvatar username={account?.username} uuid={account?.uuid} />
              <div className="who">
                <b>{username}</b>
                <span>Microsoft account</span>
              </div>
            </div>
            <button className="btn btn-ghost set-signout" onClick={onSignOut}>
              <Icon.lock width={14} height={14} /> Sign out
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

function modPolicyDescription(policy: "compatible" | "latest" | "loadout"): string {
  if (policy === "latest") {
    return "Use the newest stable mod build compatible with each server.";
  }
  if (policy === "loadout") {
    return "Use the host's exact versions; an incompatible loadout stops before launch.";
  }
  return "Keep working versions and replace only builds incompatible with Minecraft.";
}

/** The Updates row's right side: current version + a state-driven action. */
function UpdatesControl({ updater }: { updater: UpdaterController }) {
  const { state, version, supported, check, install, restart } = updater;
  const versionLabel = version ? `v${version}` : "Beacon Launcher";

  // Off-Tauri / dev: no self-update; just show the version.
  if (!supported) {
    return (
      <div className="set-update">
        <span className="set-update-ver tnum">{versionLabel}</span>
      </div>
    );
  }

  return (
    <div className="set-update">
      <span className="set-update-ver tnum">{versionLabel}</span>
      {state.kind === "available" ? (
        <button className="btn btn-primary" onClick={install}>
          <Icon.download width={14} height={14} /> Update to v{state.pending.version}
        </button>
      ) : state.kind === "installing" ? (
        <span className="set-update-status">
          <Icon.spinner className="spin" width={14} height={14} />
          {state.progress.phase === "installing"
            ? "Installing…"
            : downloadPct(state.progress) != null
              ? `Downloading… ${downloadPct(state.progress)}%`
              : "Downloading…"}
        </span>
      ) : state.kind === "ready" ? (
        <button className="btn btn-primary" onClick={restart}>
          <Icon.refresh width={14} height={14} /> Restart to update
        </button>
      ) : state.kind === "checking" ? (
        <span className="set-update-status">
          <Icon.spinner className="spin" width={14} height={14} /> Checking…
        </span>
      ) : state.kind === "uptodate" ? (
        <span className="set-update-status ok">
          <Icon.check width={14} height={14} /> Up to date
        </span>
      ) : state.kind === "error" ? (
        <button className="btn" onClick={check} title={state.message}>
          <Icon.refresh width={14} height={14} /> Check again
        </button>
      ) : (
        <button className="btn" onClick={check}>
          <Icon.refresh width={14} height={14} /> Check for updates
        </button>
      )}
    </div>
  );
}

function downloadPct(progress: {
  phase: string;
  downloaded?: number;
  total?: number | null;
}): number | null {
  if (progress.phase !== "downloading" || !progress.total) return null;
  return Math.min(100, Math.round(((progress.downloaded ?? 0) / progress.total) * 100));
}

/** A common 16:9 default to seed Custom mode with, so the inputs start sane. */
const DEFAULT_WINDOW = { width: 1280, height: 720 };

/**
 * Window-size control: a Default ↔ Custom segmented toggle, with width × height
 * inputs in Custom mode. "Default" stores null (the game picks its own size).
 *
 * The inputs hold a local DRAFT string and only commit (clamping to the
 * supported range) on blur, so a partial value never gets clamped out from
 * under the typist — selecting `1280` and typing `8` then `0` then `0` reaches
 * `800` instead of snapping to the minimum on the first digit. The draft
 * re-syncs whenever the committed value changes (toggling Custom, a blur-clamp).
 */
function WindowSizeControl({
  value,
  onChange,
}: {
  value: { width: number; height: number } | null;
  onChange: (next: { width: number; height: number } | null) => void;
}) {
  const custom = value !== null;
  const size = value ?? DEFAULT_WINDOW;
  const [draft, setDraft] = useState({
    width: String(size.width),
    height: String(size.height),
  });

  // Mirror externally-committed values into the draft. Typing doesn't commit,
  // so `value` is stable mid-edit and this never fights the input.
  useEffect(() => {
    setDraft({ width: String(size.width), height: String(size.height) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value?.width, value?.height]);

  const clamp = (n: number) =>
    Math.min(WINDOW_MAX_PX, Math.max(WINDOW_MIN_PX, Math.round(n)));
  const commit = (key: "width" | "height", raw: string) => {
    const n = Number(raw);
    const next = Number.isFinite(n) && n > 0 ? clamp(n) : size[key];
    onChange({ ...size, [key]: next });
  };

  return (
    <div className="set-window">
      <div className="seg">
        <button
          className={!custom ? "on" : ""}
          aria-pressed={!custom}
          onClick={() => onChange(null)}
        >
          Default
        </button>
        <button
          className={custom ? "on" : ""}
          aria-pressed={custom}
          onClick={() => onChange(size)}
        >
          Custom
        </button>
      </div>
      {custom ? (
        <div className="set-window-dims">
          <input
            type="number"
            className="set-window-num"
            aria-label="Window width in pixels"
            min={WINDOW_MIN_PX}
            max={WINDOW_MAX_PX}
            value={draft.width}
            onChange={(e) => setDraft((d) => ({ ...d, width: e.target.value }))}
            onBlur={(e) => commit("width", e.target.value)}
          />
          <span className="set-window-x" aria-hidden>
            ×
          </span>
          <input
            type="number"
            className="set-window-num"
            aria-label="Window height in pixels"
            min={WINDOW_MIN_PX}
            max={WINDOW_MAX_PX}
            value={draft.height}
            onChange={(e) => setDraft((d) => ({ ...d, height: e.target.value }))}
            onBlur={(e) => commit("height", e.target.value)}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Memory as a RAM stick: one chip per GB, filled to the value, with gold contact
 * pins. Click or drag along it, or use the arrow keys.
 */
function MemoryStick({
  valueGb,
  onChange,
}: {
  valueGb: number;
  onChange: (gb: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const span = MEMORY_MAX_GB - MEMORY_MIN_GB;
  const clamp = (gb: number) => Math.min(MEMORY_MAX_GB, Math.max(MEMORY_MIN_GB, gb));

  const setFromX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    onChange(clamp(MEMORY_MIN_GB + Math.round(((clientX - rect.left) / rect.width) * span)));
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setFromX(e.clientX);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.buttons === 1) setFromX(e.clientX);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    let next: number;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = valueGb - 1;
    else if (e.key === "ArrowRight" || e.key === "ArrowUp") next = valueGb + 1;
    else if (e.key === "Home") next = MEMORY_MIN_GB;
    else if (e.key === "End") next = MEMORY_MAX_GB;
    else return;
    e.preventDefault();
    onChange(clamp(next));
  };

  return (
    <div className="ram">
      <div
        ref={trackRef}
        className="ram-stick"
        role="slider"
        tabIndex={0}
        aria-valuemin={MEMORY_MIN_GB}
        aria-valuemax={MEMORY_MAX_GB}
        aria-valuenow={valueGb}
        aria-label="Memory allocation in gigabytes"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
      >
        {Array.from({ length: span + 1 }, (_, i) => MEMORY_MIN_GB + i).map((gb) => (
          <span key={gb} className={"ram-cell" + (gb <= valueGb ? " on" : "")} />
        ))}
      </div>
      <span className="ram-val">
        {valueGb}
        <small>GB</small>
      </span>
    </div>
  );
}

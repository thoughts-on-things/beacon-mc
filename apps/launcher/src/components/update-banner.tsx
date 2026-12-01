import type { UpdaterController } from "../lib/use-updater";
import { Icon } from "./icons";

/**
 * A slim bar below the title bar announcing a self-update. Only "available" is
 * dismissable; an in-progress download and a staged "restart to apply" stay put
 * (they're transient and important). Inert unless the controller has something
 * to show, so the host can render it unconditionally on the steady-state screens.
 */
export function UpdateBanner({
  controller,
  dismissed,
  onDismiss,
}: {
  controller: UpdaterController;
  dismissed: boolean;
  onDismiss: () => void;
}) {
  const { state, install, restart } = controller;

  if (state.kind === "available") {
    if (dismissed) return null;
    return (
      <div className="update-bar">
        <Icon.download width={15} height={15} />
        <span className="ub-text">
          Beacon Launcher <b>v{state.pending.version}</b> is available.
        </span>
        <div className="ub-actions">
          <button className="btn sm btn-primary" onClick={install}>
            Update now
          </button>
          <button className="ub-x" onClick={onDismiss} aria-label="Dismiss">
            <Icon.close width={14} height={14} />
          </button>
        </div>
      </div>
    );
  }

  if (state.kind === "installing") {
    const { progress } = state;
    const pct =
      progress.phase === "downloading" && progress.total
        ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
        : null;
    return (
      <div className="update-bar">
        <Icon.spinner className="spin" width={14} height={14} />
        <span className="ub-text">
          {progress.phase === "installing"
            ? "Installing update…"
            : pct != null
              ? `Downloading update… ${pct}%`
              : "Downloading update…"}
        </span>
        {pct != null ? (
          <div className="ub-bar">
            <i style={{ width: `${pct}%` }} />
          </div>
        ) : null}
      </div>
    );
  }

  if (state.kind === "ready") {
    return (
      <div className="update-bar is-ready">
        <Icon.check width={15} height={15} />
        <span className="ub-text">
          Update to <b>v{state.version}</b> is ready.
        </span>
        <div className="ub-actions">
          <button className="btn sm btn-primary" onClick={restart}>
            Restart now
          </button>
        </div>
      </div>
    );
  }

  return null;
}

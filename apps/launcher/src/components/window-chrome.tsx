import { BeaconMark } from "@thoughts-on-things/beacon-ui";
import { getCurrentWindow } from "@tauri-apps/api/window";

import type { OsClass } from "../lib/os";
import { isTauri } from "../lib/tauri";

/**
 * The window title bar, per OS idiom.
 *
 * macOS: a unified toolbar that is the window's drag region. Under Tauri the
 * title bar style is `Overlay`, so macOS draws the traffic-light controls over
 * the webview — we just reserve space. In a plain browser (dev/preview) there's
 * no native frame, so we render decorative lights.
 *
 * Windows: the window is undecorated (see tauri.windows.conf.json), so the
 * webview draws the whole caption — a draggable title region plus custom
 * minimize / maximize / close buttons wired to the Tauri window API.
 *
 * GNOME/Linux: client-side decorations (undecorated window, see
 * tauri.linux.conf.json) — a GNOME-style header bar with round window
 * controls, plus invisible edge strips that start a native resize-drag (GTK
 * gives undecorated windows no resize borders of its own).
 */
export function TitleBar({ os }: { os: OsClass }) {
  if (os === "win") return <WindowsCaption />;
  if (os === "gnome") return <GnomeHeaderBar />;
  return <MacToolbar />;
}

// NOTE: Tauri's drag handler only fires when the mousedown TARGET carries
// `data-tauri-drag-region` — children don't inherit it. Any child that covers
// the bar (the spacer, the traffic-light placeholder) must repeat the
// attribute, or it silently swallows every drag.
function MacToolbar() {
  const native = isTauri();
  return (
    <div className="tb" data-tauri-drag-region>
      {native ? (
        <div style={{ width: 60 }} aria-hidden data-tauri-drag-region />
      ) : (
        <div className="traffic" aria-hidden>
          <i className="tl-r" />
          <i className="tl-y" />
          <i className="tl-g" />
        </div>
      )}
      <div className="tb-spacer" data-tauri-drag-region />
    </div>
  );
}

function WindowsCaption() {
  const native = isTauri();
  // Only touch the Tauri window API in the native app; in the browser preview
  // the buttons are inert decoration.
  const win = native ? getCurrentWindow() : null;
  return (
    <div className="tb">
      <div className="tb-title" data-tauri-drag-region>
        <BeaconMark size={16} />
        <span className="tb-appname">Beacon</span>
      </div>
      <div className="caption">
        <button type="button" aria-label="Minimize" onClick={() => void win?.minimize()}>
          <CaptionGlyph kind="min" />
        </button>
        <button type="button" aria-label="Maximize" onClick={() => void win?.toggleMaximize()}>
          <CaptionGlyph kind="max" />
        </button>
        <button
          type="button"
          className="cap-close"
          aria-label="Close"
          onClick={() => void win?.close()}
        >
          <CaptionGlyph kind="close" />
        </button>
      </div>
    </div>
  );
}

function GnomeHeaderBar() {
  const native = isTauri();
  const win = native ? getCurrentWindow() : null;
  return (
    <>
      <div className="tb" data-tauri-drag-region>
        <div className="tb-center" data-tauri-drag-region>
          <b>Beacon</b>
          <span>Launcher</span>
        </div>
        <div className="gnome-ctl">
          <button type="button" aria-label="Minimize" onClick={() => void win?.minimize()}>
            <CaptionGlyph kind="min" />
          </button>
          <button
            type="button"
            aria-label="Maximize"
            onClick={() => void win?.toggleMaximize()}
          >
            <CaptionGlyph kind="max" />
          </button>
          <button
            type="button"
            className="g-close"
            aria-label="Close"
            onClick={() => void win?.close()}
          >
            <CaptionGlyph kind="close" />
          </button>
        </div>
      </div>
      {native ? <ResizeEdges /> : null}
    </>
  );
}

/** The eight resize-drag directions and their edge-strip class names. */
const RESIZE_EDGES = [
  ["n", "North"],
  ["s", "South"],
  ["e", "East"],
  ["w", "West"],
  ["ne", "NorthEast"],
  ["nw", "NorthWest"],
  ["se", "SouthEast"],
  ["sw", "SouthWest"],
] as const;

/**
 * Invisible edge strips that hand resizing to the window manager. An
 * undecorated GTK window has no native resize borders, so each strip's
 * pointerdown begins a native resize-drag in its direction — the WM takes the
 * pointer from there, exactly like dragging a real window edge.
 */
function ResizeEdges() {
  const win = getCurrentWindow();
  return (
    <>
      {RESIZE_EDGES.map(([edge, direction]) => (
        <div
          key={edge}
          className={`rz rz-${edge}`}
          aria-hidden
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            void win.startResizeDragging(direction);
          }}
        />
      ))}
    </>
  );
}

/** Segoe-style 10px caption glyphs (hairline strokes), colored by currentColor. */
function CaptionGlyph({ kind }: { kind: "min" | "max" | "close" }) {
  const common = {
    width: 10,
    height: 10,
    viewBox: "0 0 10 10",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1,
    "aria-hidden": true,
  } as const;
  if (kind === "min") {
    return (
      <svg {...common}>
        <line x1="0" y1="5" x2="10" y2="5" />
      </svg>
    );
  }
  if (kind === "max") {
    return (
      <svg {...common}>
        <rect x="0.5" y="0.5" width="9" height="9" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <line x1="0.5" y1="0.5" x2="9.5" y2="9.5" />
      <line x1="9.5" y1="0.5" x2="0.5" y2="9.5" />
    </svg>
  );
}

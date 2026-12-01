import "server-only";

// Where beacon web sends players to get the desktop launcher. The launcher is
// distributed by the Atlas (the public marketing/distribution site, the same one
// that hosts the CLI installer), so this points at the Atlas `/download` page.
// Falls back to the canonical Atlas when no `BEACON_ATLAS_URL` is configured
// (e.g. a self-hosted beacon that never set one). Uses the browser-facing
// display URL — NOT the in-network `BEACON_ATLAS_INTERNAL_URL` — since the link
// is followed by the player's browser.

const ATLAS_DISPLAY_URL = (process.env.BEACON_ATLAS_URL ?? "").trim();
const CANONICAL_ATLAS = "https://beacon-mc.io";

/** The configured Atlas display origin, or the canonical Atlas. */
function atlasDisplayBase(): string {
  const raw = ATLAS_DISPLAY_URL || CANONICAL_ATLAS;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    return new URL(withScheme).origin;
  } catch {
    return CANONICAL_ATLAS;
  }
}

/** The launcher download/marketing page on the Atlas. */
export function launcherDownloadHref(): string {
  return new URL("/download", atlasDisplayBase()).toString();
}

/** The direct launcher binary on the Atlas: auto-detects the visitor's platform
 *  and streams the file (not the marketing page). For a member who just wants the
 *  download, this is the one to link. */
export function launcherBinaryHref(): string {
  return new URL("/download/launcher", atlasDisplayBase()).toString();
}

/** The Atlas "all downloads" page: every platform plus the CLI, served
 *  first-party. Use for the "all platforms" / "other OS" affordance. */
export function allDownloadsHref(): string {
  return new URL("/download/all", atlasDisplayBase()).toString();
}

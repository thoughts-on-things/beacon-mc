/**
 * In-app navigation as a small pure state machine.
 *
 * One launcher window shows one screen at a time. The steady state is the
 * Servers home (`library`); the first-run / deep-link path threads sign-in →
 * confirm → launching. Keeping this as a pure reducer (no React, no Tauri)
 * makes the whole flow unit-testable and is where the real `beacon://`
 * deep-link routing plugs in.
 */

export type Screen =
  | "signin"
  | "library"
  | "server"
  | "browse"
  | "settings"
  | "confirm"
  | "launching";

export interface NavState {
  screen: Screen;
  signedIn: boolean;
  /** Loadout currently being confirmed / installed / launched. */
  activeLoadoutId: string | null;
  /** Origin of the beacon the active loadout resolves from (its web app) — from
   *  a `beacon://play` deep link, a Browse play-target resolution, or a stored
   *  install record. Null only before any target is set. */
  activeBeaconOrigin: string | null;
  /** A deep-link captured before sign-in, replayed once signed in. */
  pendingLoadoutId: string | null;
  /** The captured deep link's beacon origin, replayed alongside it. */
  pendingBeaconOrigin: string | null;
}

export type NavEvent =
  | {
      type: "deep-link";
      loadoutId: string;
      beaconOrigin?: string;
    }
  | { type: "signed-in" }
  | { type: "sign-out" }
  | { type: "session-expired" }
  | { type: "open-library" }
  | { type: "open-server"; loadoutId: string; beaconOrigin: string }
  | { type: "open-browse" }
  | { type: "open-settings" }
  | {
      type: "play";
      loadoutId: string;
      beaconOrigin: string;
      installed: boolean;
    }
  | { type: "confirm-install" }
  | { type: "launch" }
  | { type: "back-to-library" };

/**
 * Parse a Beacon deep link into its loadout id. Accepts the canonical
 * `beacon://play/<id>` from the web Play button as well as the prototype's
 * `beacon://<slug>/<id>` form. Returns null for anything that isn't a
 * `beacon:` URL with a trailing id segment.
 */
export function parseLoadoutUri(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== "beacon:") return null;
  const segments = [url.hostname, ...url.pathname.split("/")].filter(Boolean);
  const id = segments.at(-1);
  return id ?? null;
}

export function initialNavState(signedIn = true): NavState {
  return {
    screen: signedIn ? "library" : "signin",
    signedIn,
    activeLoadoutId: null,
    activeBeaconOrigin: null,
    pendingLoadoutId: null,
    pendingBeaconOrigin: null,
  };
}

export function navReduce(state: NavState, event: NavEvent): NavState {
  switch (event.type) {
    case "deep-link":
      // Cold start from a server page. Microsoft sign-in gates launching, so
      // an unauthenticated launcher parks the target until sign-in completes.
      if (!state.signedIn) {
        return {
          ...state,
          screen: "signin",
          pendingLoadoutId: event.loadoutId,
          pendingBeaconOrigin: event.beaconOrigin ?? null,
        };
      }
      // A repeat Play click for the server already installing/launching must
      // not bounce back to confirm: that unmounts the running launch mid-way.
      if (
        state.screen === "launching" &&
        state.activeLoadoutId === event.loadoutId &&
        state.activeBeaconOrigin === (event.beaconOrigin ?? null)
      ) {
        return state;
      }
      return {
        ...state,
        screen: "confirm",
        activeLoadoutId: event.loadoutId,
        activeBeaconOrigin: event.beaconOrigin ?? null,
      };

    case "signed-in":
      if (state.pendingLoadoutId) {
        return {
          ...state,
          signedIn: true,
          screen: "confirm",
          activeLoadoutId: state.pendingLoadoutId,
          activeBeaconOrigin: state.pendingBeaconOrigin,
          pendingLoadoutId: null,
          pendingBeaconOrigin: null,
        };
      }
      return { ...state, signedIn: true, screen: "library" };

    case "sign-out":
      return {
        screen: "signin",
        signedIn: false,
        activeLoadoutId: null,
        activeBeaconOrigin: null,
        pendingLoadoutId: null,
        pendingBeaconOrigin: null,
      };

    case "session-expired":
      // The stored token was revoked/expired mid-flow (discovered when a launch
      // tried to resolve the identity). Route back to sign-in but PARK the
      // active loadout so it replays once they sign in again.
      return {
        ...state,
        screen: "signin",
        signedIn: false,
        pendingLoadoutId: state.activeLoadoutId,
        pendingBeaconOrigin: state.activeBeaconOrigin,
        activeLoadoutId: null,
        activeBeaconOrigin: null,
      };

    case "open-library":
      return { ...state, screen: "library" };

    case "open-server":
      // The full-page detail for an installed server (replaces the old drawer).
      // It reuses the active target so Play from the detail launches directly.
      return {
        ...state,
        screen: "server",
        activeLoadoutId: event.loadoutId,
        activeBeaconOrigin: event.beaconOrigin,
      };

    case "open-browse":
      return { ...state, screen: "browse" };

    case "open-settings":
      return { ...state, screen: "settings" };

    case "play":
      // In-app launch of a known server. Library re-launch carries its stored
      // play target; Browse carries the target resolved from the beacon's
      // /api/play. Installed → straight to the (engine-driven) launch; not
      // installed → confirm + install first. Both carry the beacon origin.
      return {
        ...state,
        screen: event.installed ? "launching" : "confirm",
        activeLoadoutId: event.loadoutId,
        activeBeaconOrigin: event.beaconOrigin,
      };

    case "confirm-install":
      // Confirm is only reachable with a real beacon origin, so installing
      // always drives a live install + launch through the engine.
      return { ...state, screen: "launching" };

    case "launch":
      return { ...state, screen: "launching" };

    case "back-to-library":
      return { ...state, screen: "library" };
  }
}

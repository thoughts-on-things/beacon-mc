import { useCallback, useEffect, useReducer, useState } from "react";

import { BeaconMark } from "@thoughts-on-things/beacon-ui";

import { BrowseView } from "./components/browse-view";
import { ConfirmScreen } from "./components/flow/confirm";
import { FlowShell } from "./components/flow/flow-shell";
import { LaunchingScreen } from "./components/flow/launching";
import { SignInScreen } from "./components/flow/sign-in";
import { ServerDetailView } from "./components/server-detail";
import { ServersView } from "./components/servers-view";
import { SettingsView } from "./components/settings-view";
import { Sidebar, type NavKey } from "./components/sidebar";
import { UpdateBanner } from "./components/update-banner";
import { TitleBar } from "./components/window-chrome";
import { ensureAccount, hasStoredAccount, signOut } from "./lib/auth";
import { useLibrary, type InstalledServer } from "./lib/library";
import { initialNavState, navReduce } from "./lib/nav";
import { osClass, type OsClass } from "./lib/os";
import { isTauri, listenForDeepLinks, listenForPreferences, reportReady } from "./lib/tauri";
import { useDirectory } from "./lib/use-directory";
import { useUpdater } from "./lib/use-updater";

// The native OS idiom — macOS Liquid-Glass, Windows Fluent, or GNOME header
// bar. Detected from the user agent (sync, so the first paint already has the
// right chrome). `?os=mac|win|gnome` forces one so each idiom can be iterated
// on in the browser preview without that OS at hand.
function detectOs(): OsClass {
  if (typeof window !== "undefined") {
    const forced = new URLSearchParams(window.location.search).get("os");
    if (forced === "mac" || forced === "win" || forced === "gnome") return forced;
  }
  return osClass();
}
const OS = detectOs();

// Steady state starts signed in (the Library). `?firstrun` forces the
// first-run sign-in screen — used to exercise the cold-start flow before the
// real Microsoft auth + persisted session land.
function startsSignedIn(): boolean {
  if (typeof window === "undefined") return true;
  return !new URLSearchParams(window.location.search).has("firstrun");
}

export function App() {
  const [state, dispatch] = useReducer(navReduce, startsSignedIn(), initialNavState);

  // Boot gate: in the native app the real signed-in state is whether a refresh
  // token is in the keychain — check it before showing anything so a returning
  // user lands on the Library and a fresh one on sign-in (no flash). The browser
  // preview has no keychain, so it's "booted" immediately on the default state.
  const [booted, setBooted] = useState(!isTauri());
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void hasStoredAccount().then((has) => {
      if (!active) return;
      // session-expired (not sign-out) so a cold-start `beacon://play` that
      // arrived during this async check is PARKED for replay, not wiped — the
      // deep-link listener may have already set the active target optimistically.
      if (!has) dispatch({ type: "session-expired" });
      // Returning user: resolve the real Minecraft identity up front so the
      // sidebar + Library show their name and face on cold start, instead of the
      // generic "Signed in" fallback until they happen to open Settings or launch.
      // Best-effort and no-op off-Tauri / when already cached.
      else void ensureAccount();
      setBooted(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // dispatch is stable, so these stay referentially stable across renders (the
  // launch effect lists onNeedSignIn in its deps).
  const onNeedSignIn = useCallback(() => dispatch({ type: "session-expired" }), []);
  const onSignOut = useCallback(() => {
    void signOut();
    dispatch({ type: "sign-out" });
  }, []);

  // One directory fetch serves the Library hero and Browse (they never mount
  // at once). Held at the top so switching screens never refetches or remounts
  // the globe canvas. Empty (honest, retryable) when Atlas is unreachable.
  const directory = useDirectory();

  // The installed-servers library: what the player can re-launch. Drives the
  // Library grid, Downloads, and the globe's "Continue playing" highlight.
  const library = useLibrary();

  // Self-update controller: one instance at the root, shared by the update
  // banner and the Settings "Updates" section, so the boot check runs once.
  const updater = useUpdater();
  const [updateDismissed, setUpdateDismissed] = useState(false);

  // Re-launch an installed server from its stored play target.
  const onPlayInstalled = useCallback(
    (entry: InstalledServer) =>
      dispatch({
        type: "play",
        loadoutId: entry.loadoutId,
        beaconOrigin: entry.beaconOrigin,
        installed: true,
      }),
    [],
  );
  // Clicking a server card pushes the full-page detail screen.
  const onOpenServer = useCallback(
    (entry: InstalledServer) =>
      dispatch({
        type: "open-server",
        loadoutId: entry.loadoutId,
        beaconOrigin: entry.beaconOrigin,
      }),
    [],
  );
  const onOpenBrowse = useCallback(() => dispatch({ type: "open-browse" }), []);
  const onBackToServers = useCallback(() => dispatch({ type: "open-library" }), []);

  // Native shell wiring: liveness ping + beacon:// deep-link routing. Both are
  // no-ops in the browser preview, so the same tree renders either way.
  useEffect(() => {
    void reportReady();
    // The listeners attach asynchronously, so cleanup can run before they
    // resolve (StrictMode's mount/unmount/mount does exactly that). A listener
    // that resolves after cleanup is disposed on arrival instead of leaking and
    // routing every deep link twice.
    let disposed = false;
    const disposers: Array<() => void> = [];
    const keep = (fn: () => void) => {
      if (disposed) fn();
      else disposers.push(fn);
    };
    void listenForDeepLinks((loadoutId, beaconOrigin) => {
      if (!disposed) dispatch({ type: "deep-link", loadoutId, beaconOrigin });
    }).then(keep);
    void listenForPreferences(() => dispatch({ type: "open-settings" })).then(keep);
    return () => {
      disposed = true;
      disposers.forEach((fn) => fn());
    };
  }, []);

  // Keyboard shortcuts, per platform idiom: Cmd+1/2 (macOS) or Ctrl+1/2
  // (Windows/Linux) jump between the sidebar screens, Cmd/Ctrl+, opens
  // Settings (the standard Preferences shortcut), and Esc backs out of the
  // focused install/launch flow. Inert on the sign-in screen.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        e.key === "Escape" &&
        (state.screen === "confirm" || state.screen === "launching")
      ) {
        dispatch({ type: "back-to-library" });
        return;
      }
      // The platform modifier (not Alt, not the other platform's modifier),
      // only from the sidebar screens.
      const mod =
        OS === "mac" ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey) return;
      const onMainScreen =
        state.screen === "library" ||
        state.screen === "server" ||
        state.screen === "browse" ||
        state.screen === "settings";
      if (!onMainScreen) return;
      switch (e.key) {
        case "1":
          e.preventDefault();
          dispatch({ type: "open-library" });
          break;
        case "2":
          e.preventDefault();
          dispatch({ type: "open-browse" });
          break;
        case ",":
          e.preventDefault();
          dispatch({ type: "open-settings" });
          break;
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.screen]);

  const onSidebar = (key: NavKey) => {
    if (key === "library") dispatch({ type: "open-library" });
    else if (key === "browse") dispatch({ type: "open-browse" });
    else dispatch({ type: "open-settings" });
  };

  const SCREEN_TO_NAV: Partial<Record<typeof state.screen, NavKey>> = {
    browse: "browse",
    settings: "settings",
    server: "library",
  };
  const sidebarActive: NavKey = SCREEN_TO_NAV[state.screen] ?? "library";
  const onSteadyScreen =
    state.screen === "library" ||
    state.screen === "server" ||
    state.screen === "browse" ||
    state.screen === "settings";

  let body;
  switch (state.screen) {
    case "signin":
      body = <SignInScreen onSignIn={() => dispatch({ type: "signed-in" })} />;
      break;
    case "confirm":
      body = (
        <ConfirmScreen
          loadoutId={state.activeLoadoutId}
          beaconOrigin={state.activeBeaconOrigin}
          onInstall={() => dispatch({ type: "confirm-install" })}
          onCancel={() => dispatch({ type: "back-to-library" })}
        />
      );
      break;
    case "launching":
      body = (
        <LaunchingScreen
          loadoutId={state.activeLoadoutId}
          beaconOrigin={state.activeBeaconOrigin}
          onBack={() => dispatch({ type: "back-to-library" })}
          onNeedSignIn={onNeedSignIn}
        />
      );
      break;
    case "browse":
      body = (
        <div className="lw-body">
          <Sidebar active={sidebarActive} onNavigate={onSidebar} />
          <BrowseView
            beacons={directory.beacons}
            nodes={directory.nodes}
            source={directory.source}
            onRetry={directory.retry}
            library={library}
            onPlay={(loadoutId, beaconOrigin, isInstalled) =>
              dispatch({
                type: "play",
                loadoutId,
                beaconOrigin,
                installed: isInstalled,
              })
            }
          />
        </div>
      );
      break;
    case "settings":
      body = (
        <div className="lw-body">
          <Sidebar active={sidebarActive} onNavigate={onSidebar} />
          <SettingsView onSignOut={onSignOut} updater={updater} />
        </div>
      );
      break;
    case "library":
      body = (
        <div className="lw-body">
          <Sidebar active={sidebarActive} onNavigate={onSidebar} />
          <ServersView
            beacons={directory.beacons}
            nodes={directory.nodes}
            library={library}
            onPlay={onPlayInstalled}
            onOpenServer={onOpenServer}
            onBrowse={onOpenBrowse}
          />
        </div>
      );
      break;
    case "server": {
      // The active server, looked up from the library by the nav target. If it
      // was just uninstalled (gone from the library), fall back to the list.
      const detailEntry =
        library.find((e) => e.loadoutId === state.activeLoadoutId) ?? null;
      body = (
        <div className="lw-body">
          <Sidebar active={sidebarActive} onNavigate={onSidebar} />
          {detailEntry ? (
            <ServerDetailView
              entry={detailEntry}
              beacons={directory.beacons}
              nodes={directory.nodes}
              onBack={onBackToServers}
              onPlay={onPlayInstalled}
              onUninstalled={onBackToServers}
            />
          ) : (
            <ServersView
              beacons={directory.beacons}
              nodes={directory.nodes}
              library={library}
              onPlay={onPlayInstalled}
              onOpenServer={onOpenServer}
              onBrowse={onOpenBrowse}
            />
          )}
        </div>
      );
      break;
    }
  }

  return (
    <div className={`lw-win os-${OS}`}>
      <TitleBar os={OS} />
      {booted && onSteadyScreen ? (
        <UpdateBanner
          controller={updater}
          dismissed={updateDismissed}
          onDismiss={() => setUpdateDismissed(true)}
        />
      ) : null}
      {booted ? (
        body
      ) : (
        <FlowShell>
          <div className="flow-center">
            <div className="signin-mark">
              <BeaconMark size={40} />
            </div>
          </div>
        </FlowShell>
      )}
    </div>
  );
}

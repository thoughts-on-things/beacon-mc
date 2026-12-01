/**
 * The self-update controller. Mounted once at the app root and shared with the
 * update banner and the Settings "Updates" section, so the boot check runs a
 * single time and both surfaces reflect the same state.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { errorMessage } from "./errors";
import {
  checkForUpdate,
  currentVersion,
  installUpdate,
  relaunchApp,
  updaterSupported,
  type InstallProgress,
  type PendingUpdate,
} from "./updater";

export type UpdaterState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "uptodate" }
  | { kind: "available"; pending: PendingUpdate }
  | { kind: "installing"; version: string; progress: InstallProgress }
  | { kind: "ready"; version: string }
  | { kind: "error"; message: string };

export interface UpdaterController {
  state: UpdaterState;
  /** Running app version, for display ("You're on vX"). */
  version: string | null;
  /** Whether self-update is possible at all (packaged build). */
  supported: boolean;
  /** Manually check the feed (surfaces errors, unlike the boot check). */
  check: () => void;
  /** Download + stage the available update. */
  install: () => void;
  /** Restart to apply a staged update. */
  restart: () => void;
}

export function useUpdater(): UpdaterController {
  const [state, setState] = useState<UpdaterState>({ kind: "idle" });
  const [version, setVersion] = useState<string | null>(null);
  // Resolved asynchronously: the native side knows whether THIS install can
  // self-update (e.g. a Linux .deb can't — only the AppImage). Starts false so
  // nothing update-related flashes before the answer lands.
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    void currentVersion().then(setVersion);
    let active = true;
    void updaterSupported().then((ok) => {
      if (active) setSupported(ok);
    });
    return () => {
      active = false;
    };
  }, []);

  // Boot check: silent. A network/feed blip at startup shouldn't flash an error
  // banner, so a failed auto-check just leaves the state idle (the manual check
  // in Settings surfaces real errors).
  useEffect(() => {
    if (!supported) return;
    let active = true;
    void checkForUpdate()
      .then((pending) => {
        // Only from idle: a manual check may have already moved on.
        if (active && pending) {
          setState((s) => (s.kind === "idle" ? { kind: "available", pending } : s));
        }
      })
      .catch(() => {
        /* silent on boot */
      });
    return () => {
      active = false;
    };
  }, [supported]);

  // The latest state for the callbacks below, which must decide from it
  // without doing work inside a setState updater (React may run an updater
  // more than once, e.g. StrictMode double-invokes them, which would start two
  // downloads).
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const check = useCallback(() => {
    // Don't clobber an update that is already downloading or staged.
    const busy = stateRef.current.kind;
    if (busy === "checking" || busy === "installing" || busy === "ready") return;
    stateRef.current = { kind: "checking" };
    setState({ kind: "checking" });
    void checkForUpdate()
      .then((pending) =>
        setState(pending ? { kind: "available", pending } : { kind: "uptodate" }),
      )
      .catch((e: unknown) =>
        setState({ kind: "error", message: errorMessage(e, "Couldn't check for updates.") }),
      );
  }, []);

  const install = useCallback(() => {
    const s = stateRef.current;
    if (s.kind !== "available") return;
    const pending = s.pending;
    const installing: UpdaterState = {
      kind: "installing",
      version: pending.version,
      progress: { phase: "downloading", downloaded: 0, total: null },
    };
    stateRef.current = installing;
    setState(installing);
    void installUpdate(pending, (progress) =>
      setState({ kind: "installing", version: pending.version, progress }),
    )
      .then(() => setState({ kind: "ready", version: pending.version }))
      .catch((e: unknown) =>
        setState({ kind: "error", message: errorMessage(e, "The update failed to install.") }),
      );
  }, []);

  const restart = useCallback(() => {
    void relaunchApp();
  }, []);

  return { state, version, supported, check, install, restart };
}

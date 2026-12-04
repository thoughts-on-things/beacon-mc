/**
 * Loads the live Atlas directory — the launcher's only source of globe pins.
 *
 * The directory is the live truth; there is no mock fallback. When Atlas is
 * unreachable the globe is honestly empty (`source: "offline"`) with a retry,
 * rather than showing invented servers. Beacons keep their full
 * `PublicGlobeBeacon` shape (including `publicUrl`) so the launcher can resolve a
 * server's play target and geo-match an installed server back to its pin. The
 * shape is a structural superset of `@thoughts-on-things/beacon-ui`'s `GlobeBeacon`, so it drops
 * straight into `<LiveEarth>`. Mounted once at the `App` level and threaded down,
 * so a single fetch serves both the Library hero and Browse and the globe canvas
 * is never remounted.
 */
import { useCallback, useEffect, useState } from "react";

import type {
  PublicAtlasNode,
  PublicGlobeBeacon,
} from "@thoughts-on-things/beacon-protocol/directory";

import { fetchDirectory } from "./atlas";

/** Where the rendered beacons came from. `loading` is the pre-fetch state;
 *  `offline` means Atlas was unreachable (the globe is empty, retryable). */
export type DirectorySource = "loading" | "live" | "offline";

interface DirectoryState {
  beacons: PublicGlobeBeacon[];
  nodes: PublicAtlasNode[];
  source: DirectorySource;
  /** The error that triggered the offline state, if any. */
  error: unknown;
}

export interface DirectoryData extends DirectoryState {
  /** Re-attempt the live fetch (e.g. after Atlas comes back). */
  retry: () => void;
}

export function useDirectory(): DirectoryData {
  const [state, setState] = useState<DirectoryState>({
    beacons: [],
    nodes: [],
    source: "loading",
    error: null,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    // On a retry (not the first mount), flip back to loading but keep the pins
    // already on the globe so it never flashes empty while re-fetching.
    if (attempt > 0) {
      setState((prev) => ({ ...prev, source: "loading", error: null }));
    }
    fetchDirectory(controller.signal)
      .then((res) => {
        setState({
          beacons: res.beacons,
          nodes: res.nodes ?? [],
          source: "live",
          error: null,
        });
      })
      .catch((error: unknown) => {
        // AbortError fires on unmount/StrictMode double-invoke; not an outage.
        if (controller.signal.aborted) return;
        setState({ beacons: [], nodes: [], source: "offline", error });
      });
    return () => controller.abort();
  }, [attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { ...state, retry };
}

import { useEffect, useState } from "react";

import { invoke } from "@tauri-apps/api/core";

import type { InstalledServer } from "./library";
import { isTauri } from "./tauri";

interface LocalFileDto {
  path: string;
  sizeBytes: number;
}

/**
 * On-disk byte size per installed loadout, summed from the native instance
 * listing. A size of 0 means the loadout is recorded but not cached on disk
 * (e.g. after a data wipe); a missing key means it hasn't resolved yet. Empty
 * off-Tauri (the dev preview), where there is no instance directory.
 *
 * Walks one instance at a time and streams each size in as it lands: a parallel
 * fan-out makes N full directory walks fight each other for the disk, and an
 * all-or-nothing Promise.all keeps every row blank until the slowest finishes.
 */
export function useInstanceSizes(
  library: InstalledServer[],
): Record<string, number> {
  const [sizes, setSizes] = useState<Record<string, number>>({});
  // A stable dependency key so the effect only re-runs when the set changes.
  const key = library.map((e) => e.loadoutId).join(",");

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void (async () => {
      for (const entry of library) {
        if (!active) return;
        let total = 0;
        try {
          const files = await invoke<LocalFileDto[]>("instance_list", {
            loadoutId: entry.loadoutId,
          });
          total = files.reduce((sum, f) => sum + f.sizeBytes, 0);
        } catch {
          // Unreadable instance: show 0 rather than blocking the rest.
        }
        if (!active) return;
        setSizes((prev) => ({ ...prev, [entry.loadoutId]: total }));
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return sizes;
}

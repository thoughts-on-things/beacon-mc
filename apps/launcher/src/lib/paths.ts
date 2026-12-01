/**
 * The hermetic data root and its lifecycle actions.
 *
 * Everything the launcher installs (runtimes, instances, settings) lives under
 * one folder, so cleanup is "delete that folder." These wrap the Rust commands
 * that report it, reveal it in the file manager, and wipe it. No-ops off-Tauri.
 */
import { useEffect, useState } from "react";

import { invoke } from "@tauri-apps/api/core";

import { isTauri } from "./tauri";

let cached: string | null = null;

/** Absolute data root, or null off-Tauri (the dev preview). */
export async function fetchDataDir(): Promise<string | null> {
  if (!isTauri()) return null;
  if (cached) return cached;
  cached = await invoke<string>("data_dir");
  return cached;
}

/** Reveal the data folder in Finder/Explorer. */
export async function openDataDir(): Promise<void> {
  if (isTauri()) await invoke("reveal_data_dir");
}

/** Delete everything the launcher downloaded (one-click uninstall of data). */
export async function removeAllData(): Promise<void> {
  if (isTauri()) await invoke("remove_all_data");
}

/** Reactive read of the data root (null until it loads / off-Tauri). */
export function useDataDir(): string | null {
  const [dir, setDir] = useState<string | null>(cached);
  useEffect(() => {
    let active = true;
    void fetchDataDir().then((value) => {
      if (active) setDir(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return dir;
}

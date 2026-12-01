/**
 * Self-update over the Tauri updater plugin.
 *
 * The packaged app checks Atlas's signed update feed
 * (`https://beacon-mc.io/download/launcher/latest.json`, configured in
 * tauri.conf.json with our minisign pubkey), downloads + verifies a newer
 * bundle, and relaunches to apply it. All of this is native: in the browser
 * preview and in `tauri dev` (whose version is the unstamped `0.0.0`, which the
 * live feed would always consider stale) these are inert, so the auto-check is
 * gated to packaged builds.
 */
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

import { isTauri } from "./tauri";

/** True only in a packaged build, where self-update is meaningful. Dev/preview
 *  run the unstamped `0.0.0` against the real feed, so they'd report an update
 *  forever — keep the auto-check off there. */
export function isUpdaterSupported(): boolean {
  return isTauri() && import.meta.env.PROD;
}

/**
 * Whether self-update works for this specific install. Refines
 * {@link isUpdaterSupported} with the native check: on Linux only an AppImage
 * can self-update — a .deb install gets new versions from the package
 * manager / a re-download, so offering the in-app update would just fail.
 */
export async function updaterSupported(): Promise<boolean> {
  if (!isUpdaterSupported()) return false;
  try {
    return await invoke<boolean>("updater_supported");
  } catch {
    // An older shell without the command: every pre-existing platform
    // supported self-update, so default on.
    return true;
  }
}

/** The running app version (e.g. "0.37.0"), or null off-Tauri. */
export async function currentVersion(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    return await getVersion();
  } catch {
    return null;
  }
}

/** A resolved, available update — holds the plugin handle to download + apply. */
export interface PendingUpdate {
  version: string;
  notes: string | null;
  handle: Update;
}

/**
 * Check the feed for a newer version. Returns null when up to date or when
 * self-update isn't supported (browser / dev). Throws on a network/feed error so
 * a manual check can surface it; the boot check swallows it.
 */
export async function checkForUpdate(): Promise<PendingUpdate | null> {
  if (!isUpdaterSupported()) return null;
  const update = await check();
  if (!update) return null;
  return { version: update.version, notes: update.body ?? null, handle: update };
}

export type InstallProgress =
  | { phase: "downloading"; downloaded: number; total: number | null }
  | { phase: "installing" }
  | { phase: "done" };

/**
 * Download + verify + stage the update, reporting byte progress. The bundle is
 * minisign-verified against the configured pubkey by the plugin before install,
 * so a tampered artifact is rejected here. Call `relaunchApp()` afterward to
 * apply it.
 */
export async function installUpdate(
  pending: PendingUpdate,
  onProgress?: (progress: InstallProgress) => void,
): Promise<void> {
  let downloaded = 0;
  let total: number | null = null;
  await pending.handle.downloadAndInstall((event) => {
    switch (event.event) {
      case "Started":
        total = event.data.contentLength ?? null;
        onProgress?.({ phase: "downloading", downloaded: 0, total });
        break;
      case "Progress":
        downloaded += event.data.chunkLength;
        onProgress?.({ phase: "downloading", downloaded, total });
        break;
      case "Finished":
        onProgress?.({ phase: "installing" });
        break;
    }
  });
  onProgress?.({ phase: "done" });
}

/** Restart the app to apply a staged update. */
export async function relaunchApp(): Promise<void> {
  await relaunch();
}

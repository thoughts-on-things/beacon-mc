/**
 * Thin wrappers over the Tauri bridge.
 *
 * Everything here is a no-op when the frontend runs in a plain browser (the
 * dev server / preview), so the same React tree works in both contexts. The
 * native shell registers the `beacon://` scheme and a `launcher_platform`
 * command (see `src-tauri/`); this is the seam where the real loadout API and
 * Microsoft auth will plug in.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";

import { attachDeepLinkListener } from "./deep-links";

/** True only inside the Tauri webview (not the dev server / browser preview). */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Exercise the Rust command bridge once on boot and log what the native shell
 * reports. Purely a liveness check.
 */
export async function reportReady(): Promise<void> {
  if (!isTauri()) return;
  try {
    const platform = await invoke<string>("launcher_platform");
    console.info(`[beacon-launcher] native shell ready · ${platform}`);
  } catch (err) {
    console.warn("[beacon-launcher] IPC ping failed", err);
  }
}

/**
 * Subscribe to `beacon://` deep links opened while the app is running (or that
 * launched it). Calls `onLoadout` with each parsed loadout id and the beacon's
 * origin. Member-only access is authorized later by the launcher's Beacon
 * session, so the link itself carries no credential. Returns an unsubscribe
 * function; resolves to a no-op off-Tauri.
 */
export async function listenForDeepLinks(
  onLoadout: (loadoutId: string, beaconOrigin?: string) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  return attachDeepLinkListener(
    { getCurrent, onOpenUrl },
    onLoadout,
    (err) => console.warn("[beacon-launcher] startup deep link read failed", err),
  );
}

/**
 * Subscribe to the native menu's "Settings… ⌘," item (the Rust shell emits
 * `menu:preferences`). Calls `onOpen` each time; returns an unsubscribe
 * function and resolves to a no-op off-Tauri.
 */
export async function listenForPreferences(
  onOpen: () => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  return listen("menu:preferences", () => onOpen());
}
